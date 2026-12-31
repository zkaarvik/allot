/**
 * What can be done with bank links, for an account's bank line, the account list and the Bank links
 * screen: for one link, sync now, sign in again or choose new accounts (update mode), stop syncing,
 * resume and remove; syncing every link; and changing what a bank account feeds.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { dayLabel } from "../../domain/dates";
import {
  type BankAccount,
  type Connection,
  type SyncRequest,
  canSync,
  feedAccount,
  finishUpdateLink,
  pauseLink,
  refreshAfterBackgroundSync,
  removeLink,
  resumeLink,
  startUpdateLink,
  suggestedKind,
  syncAllSummary,
  syncFailed,
  syncNow,
  syncSummary,
  unfeedAccount,
} from "../lib/connections";
import { accountsQuery, planKeys } from "../lib/plan";
import { forgetLinkSession, openPlaidLink, rememberLinkSession } from "../lib/plaidLink";
import { useToday } from "../lib/thisMonth";
import { showToast } from "../lib/toast";
import { bankAccountName } from "./bankAccountName";
import type { Feed } from "./LinkBankDialog";
import { type Added, addedAccount, addNewAccount, forgetNewAccount } from "./newAccounts";

export function useLinkActions(planId: string, link: Connection) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: planKeys.all(planId) });
  const reportSync = (result: SyncRequest) => {
    showToast({ message: syncSummary(link.institutionName, result), tone: syncFailed(result) ? "error" : "info" });
    if (result.background) refreshAfterBackgroundSync(queryClient, planId);
  };
  const onError = (error: Error) => showToast({ message: error.message, tone: "error" });

  const sync = useMutation({
    mutationFn: () => syncNow(planId, link.id),
    onSuccess: reportSync,
    onError,
    onSettled: refresh,
  });

  // Update mode (§9.4): sign in again, or add accounts the bank has added. Never a new link.
  const relink = useMutation({
    mutationFn: async (newAccounts: boolean) => {
      const session = await startUpdateLink(planId, link.id, newAccounts);
      if (session.provider === "plaid") {
        rememberLinkSession({ planId, token: session.token, purpose: { kind: "update", connectionId: link.id } });
        const outcome = await openPlaidLink(session.token);
        forgetLinkSession();
        if (outcome.kind === "exit") {
          if (outcome.message) throw new Error(outcome.message);
          return null;
        }
      }
      return finishUpdateLink(planId, link.id);
    },
    onSuccess: (result) => {
      if (!result) return;
      if (result.sync) reportSync(result.sync);
      else showToast({ message: `Signed in to ${link.institutionName} again. It's still paused.` });
    },
    onError,
    onSettled: refresh,
  });

  const pause = useMutation({
    mutationFn: () => pauseLink(planId, link.id),
    onSuccess: () => showToast({ message: `Paused syncing ${link.institutionName}.` }),
    onError,
    onSettled: refresh,
  });
  const resume = useMutation({
    mutationFn: () => resumeLink(planId, link.id),
    onSuccess: reportSync,
    onError,
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: () => removeLink(planId, link.id),
    onSuccess: () => showToast({ message: `Removed the link to ${link.institutionName}.` }),
    onError,
    onSettled: refresh,
  });

  const needsSignIn =
    link.status === "login_required" || link.status === "pending_expiration" || link.status === "pending_disconnect";
  const busy = sync.isPending || relink.isPending || pause.isPending || resume.isPending || remove.isPending;
  return { sync, relink, pause, resume, remove, needsSignIn, busy };
}

/** Syncs every link that can be, one after another: each changes the plan, and two at once would get in each other's way. */
export function useSyncAll(planId: string, links: Connection[]) {
  const queryClient = useQueryClient();
  const ready = links.filter(canSync);
  const sync = useMutation({
    mutationFn: async () => {
      const results: { institution: string; result: SyncRequest | Error }[] = [];
      for (const link of ready) {
        const result = await syncNow(planId, link.id).catch((error: unknown) =>
          error instanceof Error ? error : new Error(String(error)),
        );
        results.push({ institution: link.institutionName, result });
      }
      return results;
    },
    onSuccess: (results) => {
      const { message, failed } = syncAllSummary(results);
      showToast({ message, tone: failed ? "error" : "info" });
      if (results.some(({ result }) => !(result instanceof Error) && result.background))
        refreshAfterBackgroundSync(queryClient, planId);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: planKeys.all(planId) }),
  });
  return { sync, count: ready.length };
}

/** Changes what a bank account feeds: an account, a new one, or nothing. */
export function useFeed(planId: string) {
  const queryClient = useQueryClient();
  const today = useToday();

  /** Adds the bank account's new account, or gives the one an earlier try added. */
  async function newAccount(bank: BankAccount): Promise<Added> {
    const { accounts } = await queryClient.fetchQuery(accountsQuery(planId));
    const before = addedAccount(planId, bank.connectionAccountId);
    // One that was added and then removed or closed is left alone, and another is added.
    if (before && accounts.some((a) => a.id === before.id && !a.closed)) return before;
    const names = accounts.map((a) => a.name);
    return addNewAccount(planId, bank, {
      name: bankAccountName(bank, names),
      kind: suggestedKind(bank.type, null),
      today,
    });
  }

  return useMutation({
    mutationFn: async ({ bank, feed }: { bank: BankAccount; feed: Feed; accountName: string | undefined }) => {
      const id = bank.connectionAccountId;
      const before = addedAccount(planId, id);
      const added = feed === "new" ? await newAccount(bank) : before?.id === feed ? before : null;
      const accountId = added?.id ?? feed;
      const result =
        feed === "skip"
          ? await unfeedAccount(planId, id, today)
          : await feedAccount(planId, id, accountId, added?.from ?? today);
      forgetNewAccount(planId, id, accountId);
      return result;
    },
    onSuccess: (result, { bank, feed, accountName }) => {
      if (!("activeFrom" in result)) return showToast({ message: `Transactions from ${bank.name} no longer come in.` });
      const to = feed === "new" ? "a new account" : (accountName ?? "the account");
      const { activeFrom } = result;
      const starting =
        activeFrom > today
          ? "tomorrow."
          : activeFrom === today
            ? "today."
            : `${dayLabel(activeFrom, today)}. They arrive with the next sync.`;
      showToast({ message: `Transactions from ${bank.name} now go to ${to}, starting ${starting}` });
    },
    onError: (error) => showToast({ message: error.message, tone: "error" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: planKeys.all(planId) }),
  });
}
