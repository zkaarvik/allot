/**
 * Bank connections from the browser (technical design §9): the plan's links, linking a bank, choosing
 * what each bank account feeds, and syncing. Linking isn't undone from the activity list, so these
 * writes don't show an Undo toast.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import type { AccountKind } from "../../db/schema";
import { api, call } from "./api";
import { keyHeader, planApi, planKeys } from "./plan";

export type Connection = InferResponseType<typeof planApi.connections.$get, 200>["connections"][number];
export type BankAccount = Connection["accounts"][number];
export type LinkedBankAccount = InferResponseType<typeof planApi.connections.$post, 201>["accounts"][number];
/** A sync that ran within the request (the Fake bank), or one started in the background (a real bank). */
export type SyncRequest = InferResponseType<(typeof planApi.connections)[":connectionId"]["sync"]["$post"], 200>;

export const connectionsQuery = (planId: string) =>
  queryOptions({
    // Under the plan's key, so every write that refreshes the plan refreshes links too.
    queryKey: [...planKeys.all(planId), "connections"],
    queryFn: () => call(planApi.connections.$get({ param: { planId } })),
  });

/**
 * Reads the plan's links again once a bank is linked. It's linked from then on, whether or not its accounts are
 * given anything to feed.
 */
export const refreshLinks = (queryClient: QueryClient, planId: string) =>
  queryClient.invalidateQueries({ queryKey: connectionsQuery(planId).queryKey });

export type LinkProvider = "plaid" | "fake";

export const providersQuery = (planId: string) =>
  queryOptions({
    queryKey: [...planKeys.all(planId), "link-providers"],
    queryFn: () => call(planApi.connections.providers.$get({ param: { planId } })),
    staleTime: Infinity,
  });

export const startLink = (planId: string, provider: LinkProvider) =>
  call(planApi.connections["link-session"].$post({ param: { planId }, json: { provider } }));

/** Hands what the link flow gave back to the Worker, which stores the link and lists its accounts. */
export const completeLink = (
  planId: string,
  provider: LinkProvider,
  publicToken: string,
  extra: { institutionId?: string | null; accountMasks?: string[]; linkSessionId?: string | null } = {},
) =>
  call(
    planApi.connections.$post({
      param: { planId },
      json: {
        provider,
        publicToken,
        ...(extra.institutionId ? { institutionId: extra.institutionId } : {}),
        ...(extra.accountMasks?.length ? { accountMasks: extra.accountMasks } : {}),
        ...(extra.linkSessionId ? { linkSessionId: extra.linkSessionId } : {}),
      },
    }),
  );

export const completeFakeLink = (planId: string, institutionId: string) =>
  completeLink(planId, "fake", `fake-public-${institutionId}`, { institutionId });

/** Update mode: a link session to sign in again, or to add the accounts the bank has added. */
export const startUpdateLink = (planId: string, connectionId: string, newAccounts: boolean) =>
  call(
    planApi.connections[":connectionId"]["link-session"].$post({
      param: { planId, connectionId },
      json: { newAccounts },
    }),
  );

/** Update mode finished: the Worker sets the link back to ok, reads its accounts and syncs. */
export const finishUpdateLink = (planId: string, connectionId: string) =>
  call(planApi.connections[":connectionId"].relinked.$post({ param: { planId, connectionId } }));

export const feedAccount = (planId: string, connectionAccountId: string, accountId: string, activeFrom: string) =>
  call(
    planApi.connections.accounts[":connectionAccountId"].feeds.$put({
      param: { planId, connectionAccountId },
      json: { accountId, activeFrom },
    }),
  );

export const syncNow = (planId: string, connectionId: string) =>
  call(planApi.connections[":connectionId"].sync.$post({ param: { planId, connectionId } }));

/** "Stop syncing" (T3): the link, its login and what its accounts feed are kept. */
export const pauseLink = (planId: string, connectionId: string) =>
  call(planApi.connections[":connectionId"].pause.$post({ param: { planId, connectionId } }));

/** "Resume": syncs from where it stopped. */
export const resumeLink = (planId: string, connectionId: string) =>
  call(planApi.connections[":connectionId"].resume.$post({ param: { planId, connectionId } }));

/** "Remove the link at Plaid" (T3): can't be undone; linking the bank again uses a new link. */
export const removeLink = (planId: string, connectionId: string) =>
  call(planApi.connections[":connectionId"].$delete({ param: { planId, connectionId } }));

/** Stops a bank account feeding its Allot account from `activeTo`. Its transactions stay. */
export const unfeedAccount = (planId: string, connectionAccountId: string, activeTo: string) =>
  call(
    planApi.connections.accounts[":connectionAccountId"].feeds.$delete({
      param: { planId, connectionAccountId },
      json: { activeTo },
    }),
  );

export const createAccount = (
  planId: string,
  json: { name: string; kind: AccountKind; onBudget: boolean; startingBalance: number; date: string },
  /** The same for each try at adding one account, so a try whose answer was lost doesn't add it twice. */
  key: string = crypto.randomUUID(),
) => call(planApi.accounts.$post({ param: { planId }, json }, keyHeader(key)));

/** The account kind a bank account most likely is, from the bank's type and subtype. */
export function suggestedKind(type: string | null, subtype: string | null): AccountKind {
  const sub = subtype?.toLowerCase() ?? "";
  if (type === "credit") return "credit_card";
  if (type === "investment") return "investment";
  if (type === "loan") return sub.includes("mortgage") ? "mortgage" : "loan";
  if (sub.includes("saving")) return "savings";
  if (type === "depository") return "chequing";
  return "other_asset";
}

/** Whether a sync stopped with a problem the person should see. */
export const syncFailed = (result: SyncRequest) => !result.background && result.error !== null;

/**
 * Refreshes the plan a few times after a sync starts in the background, so its transactions and the
 * link's status appear without reloading.
 */
export function refreshAfterBackgroundSync(queryClient: QueryClient, planId: string) {
  for (const delay of [5_000, 20_000, 60_000])
    setTimeout(() => void queryClient.invalidateQueries({ queryKey: planKeys.all(planId) }), delay);
}

/** One line for a sync's result: "RBC: 12 new transactions to approve". */
export function syncSummary(institution: string, result: SyncRequest): string {
  if (result.background) return `Syncing ${institution}. New transactions show up here in a minute or two.`;
  if (result.error)
    return statusMessage(institution, result.status) ?? `${institution} didn't sync: ${result.error.message}`;
  const { inserted, posted, matched, removed } = result.totals;
  const parts = [
    inserted > 0 ? `${inserted} new ${inserted === 1 ? "transaction" : "transactions"} to approve` : null,
    posted > 0 ? `${posted} posted` : null,
    matched > 0 ? `${matched} matched to ones you entered` : null,
    removed > 0 ? `${removed} removed by the bank` : null,
  ].filter((p) => p !== null);
  return `${institution}: ${parts.length > 0 ? parts.join(", ") : "nothing new"}`;
}

/** What a link's status means for the person, or null when it's syncing normally. */
export function statusMessage(institution: string, status: Connection["status"]): string | null {
  switch (status) {
    case "ok":
    case "paused":
    case "removed":
      return null;
    case "login_required":
      return `${institution} needs you to sign in again before it can sync.`;
    case "pending_expiration":
    case "pending_disconnect":
      return `${institution}'s link expires soon. Sign in again to keep it.`;
    case "revoked":
      return `Access to ${institution} was withdrawn at the bank, so it no longer syncs. Link the bank again, or remove the link.`;
    case "error":
      return `${institution} didn't answer the last sync. Try syncing again.`;
  }
}

/** A few words about a link for an account's row in the list, or null when it's syncing normally. */
export function linkNote({ status }: Pick<Connection, "status">): { text: string; problem: boolean } | null {
  switch (status) {
    case "ok":
    case "removed":
      return null;
    case "paused":
      return { text: "Syncing paused", problem: false };
    case "login_required":
    case "pending_expiration":
    case "pending_disconnect":
      return { text: "Sign in again", problem: true };
    case "revoked":
      return { text: "Access withdrawn", problem: true };
    case "error":
      return { text: "Didn't sync", problem: true };
  }
}

/**
 * What the account list says under the accounts: problems with links that feed none, and banks with accounts
 * Allot hasn't been given. Bank accounts that feed nothing are left out, because that's often on purpose.
 */
export const notesWithoutRow = (links: Connection[]) =>
  links.flatMap((link): { key: string; text: string; problem: boolean }[] => {
    const problem = link.accounts.some((a) => a.accountId) ? null : statusMessage(link.institutionName, link.status);
    if (problem) return [{ key: link.id, text: problem, problem: true }];
    return link.newAccountsAt !== null
      ? [{ key: link.id, text: `${link.institutionName} has new accounts.`, problem: false }]
      : [];
  });

/** A bank account with the link it comes through. */
export interface BankSource {
  link: Connection;
  bank: BankAccount;
}

/** What feeds each Allot account, by its ID. The server lets one bank account feed each at a time. */
export function sourcesByAccount(links: Connection[]): Map<string, BankSource> {
  return new Map(
    links.flatMap((link) =>
      link.accounts.flatMap((bank) => (bank.accountId ? [[bank.accountId, { link, bank }] as const] : [])),
    ),
  );
}

/** Links Sync can be pressed for: not stopped, withdrawn or waiting for a sign-in. */
export const canSync = (link: Connection) =>
  link.status === "ok" ||
  link.status === "error" ||
  link.status === "pending_expiration" ||
  link.status === "pending_disconnect";

const syncedFormats = new Map<string, Intl.DateTimeFormat>();

/** "Synced Dec 15, 3:04 p.m." in the household's time zone, without the period some versions of en-CA put after the month. */
export function syncedLabel(at: number | null, timeZone: string): string {
  if (at === null) return "Not synced yet";
  let format = syncedFormats.get(timeZone);
  if (!format)
    syncedFormats.set(
      timeZone,
      (format = new Intl.DateTimeFormat("en-CA", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone,
      })),
    );
  return `Synced ${format.format(at).replace(/^([A-Za-z]{3})\./, "$1")}`;
}

/** One line for syncing every bank, from each link's result or the error that stopped it. */
export function syncAllSummary(results: { institution: string; result: SyncRequest | Error }[]): {
  message: string;
  failed: boolean;
} {
  const only = results[0];
  if (results.length === 1 && only) {
    const { institution, result } = only;
    return result instanceof Error
      ? { message: result.message, failed: true }
      : { message: syncSummary(institution, result), failed: syncFailed(result) };
  }
  const bad = results.filter((r) => r.result instanceof Error || syncFailed(r.result));
  const inserted = results.reduce(
    (sum, { result }) => sum + (result instanceof Error || result.background ? 0 : result.totals.inserted),
    0,
  );
  const background = results.some(({ result }) => !(result instanceof Error) && result.background);
  const parts = [
    inserted > 0
      ? `${inserted} new ${inserted === 1 ? "transaction" : "transactions"} to approve.`
      : background
        ? null
        : bad.length < results.length
          ? "Nothing new from the banks."
          : null,
    background ? "More transactions can show up here in a minute or two." : null,
    bad.length > 0 ? `${[...new Set(bad.map((r) => r.institution))].join(", ")} didn't sync.` : null,
  ].filter((p) => p !== null);
  return { message: parts.join(" "), failed: bad.length > 0 };
}

// ---- The Fake bank's dev controls (development only) ----

export const fakeBankQuery = queryOptions({
  queryKey: ["dev", "fake"],
  queryFn: () => call(api.dev.fake.$get()),
});

export const moveFakeClock = (json: { days?: number; date?: string | null }) =>
  call(api.dev.fake.clock.$post({ json: { ...json, sync: true } }));

export const setFakeSwitch = (
  connectionId: string,
  name: "login_broken" | "down" | "new_accounts" | "revoked",
  on: boolean,
) => call(api.dev.fake.switches.$post({ json: { connectionId, name, on } }));
