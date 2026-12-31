/**
 * What can be done with bank links, for an account's bank line, the account list and the Bank links
 * screen: for one link, sync now, sign in again or choose new accounts (update mode), stop syncing,
 * resume and remove; syncing every link; and changing what a bank account feeds.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { addDays, dayLabel } from "../../domain/dates";
import {
  type BankAccount,
  type Connection,
  type SyncRequest,
  canSync,
  createAccount,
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
import { kept, useKept } from "../lib/kept";
import { type AccountSummary, accountsQuery, planKeys } from "../lib/plan";
import { forgetLinkSession, openPlaidLink, rememberLinkSession } from "../lib/plaidLink";
import { useToday } from "../lib/thisMonth";
import { showToast } from "../lib/toast";
import { bankAccountName } from "./bankAccountName";
import { accountKindOptions } from "./KindSelect";
import type { Feed } from "./LinkBankDialog";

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

/** A new account being added for a bank account, until the bank account feeds it. */
interface NewAccount {
  /** The same for each try, so one whose answer was lost doesn't add the account twice. */
  key: string;
  /** The day it starts and the bank's balance then, which stay the same however late it's tried again. */
  date: string;
  startingBalance: number;
  /** Null until Allot has answered that it's added. */
  addedId: string | null;
}

const noNewAccounts: Record<string, NewAccount> = {};
/** By `connectionAccountId`. Kept when the screen closes, since the account stays in the plan. */
const newAccountsKey = (planId: string) => `new-accounts ${planId}`;

/** The account that an earlier try added for a bank account and that it doesn't feed yet, if it's still open. */
export function useAddedAccount(planId: string, connectionAccountId: string, accounts: readonly AccountSummary[]) {
  const [all] = useKept(newAccountsKey(planId), noNewAccounts);
  return accounts.find((a) => a.id === all[connectionAccountId]?.addedId && !a.closed);
}

/** Changes what a bank account feeds: an account, a new one, or nothing. */
export function useFeed(planId: string) {
  const queryClient = useQueryClient();
  const today = useToday();
  const [, setNewAccounts] = useKept(newAccountsKey(planId), noNewAccounts);

  /** Adds the bank account's new account, or gives the one an earlier try added. */
  async function newAccount(bank: BankAccount): Promise<{ id: string; date: string }> {
    const id = bank.connectionAccountId;
    const { accounts } = await queryClient.fetchQuery(accountsQuery(planId));
    const before = kept(newAccountsKey(planId), noNewAccounts)[id];
    if (before?.addedId && accounts.some((a) => a.id === before.addedId && !a.closed))
      return { id: before.addedId, date: before.date };
    // One that was added and then removed or closed is left alone, and another is added.
    const adding: NewAccount =
      before && !before.addedId
        ? before
        : { key: crypto.randomUUID(), date: today, startingBalance: bank.balanceCurrent ?? 0, addedId: null };
    setNewAccounts((all) => ({ ...all, [id]: adding }));
    const kind = suggestedKind(bank.type, null);
    const { value } = await createAccount(
      planId,
      {
        name: bankAccountName(
          bank,
          accounts.map((a) => a.name),
        ),
        kind,
        onBudget: accountKindOptions.find((k) => k.id === kind)?.budget ?? false,
        startingBalance: adding.startingBalance,
        date: adding.date,
      },
      adding.key,
    );
    setNewAccounts((all) => ({ ...all, [id]: { ...adding, addedId: value.id } }));
    return { id: value.id, date: adding.date };
  }

  return useMutation({
    mutationFn: async ({ bank, feed }: { bank: BankAccount; feed: Feed; accountName: string | undefined }) => {
      const id = bank.connectionAccountId;
      const before = kept(newAccountsKey(planId), noNewAccounts)[id];
      const added =
        feed === "new" ? await newAccount(bank) : before?.addedId === feed ? { id: feed, date: before.date } : null;
      const accountId = added?.id ?? feed;
      const result =
        feed === "skip"
          ? await unfeedAccount(planId, id, today)
          : // As when linking: the bank's balance starts a new account, so its transactions come from the day after.
            await feedAccount(planId, id, accountId, added ? addDays(added.date, 1) : today);
      // From here the new account is like any other, whichever bank account feeds it.
      setNewAccounts((all) =>
        Object.fromEntries(Object.entries(all).filter(([bankId, a]) => bankId !== id && a.addedId !== accountId)),
      );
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
