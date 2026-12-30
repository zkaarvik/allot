/**
 * Bank connections (technical design §9): linking a bank, choosing which Allot account each of its
 * accounts feeds, and syncing. Providers are reached only through here; the access token is encrypted
 * before it's stored and decrypted only to hand to the provider.
 *
 * A sync is three kinds of step (fetch a page, apply it, finish with balances), run by the
 * `SyncConnection` Workflow (`workflows/syncConnection.ts`, §9.3) or, for the Fake bank and tests, in a
 * loop within the request (`syncConnection`).
 */
import { takesOverFrom } from "./bankStart";
import { and, count, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { dayLabel } from "../../domain/dates";
import { todayIn } from "../../domain/months";
import type { BatchItem } from "drizzle-orm/batch";
import { ulid } from "ulid";
import type { BankTxn, ProviderAccount, ProviderBalance } from "../../domain/bank/types";
import { currencyName, otherCurrency } from "../../domain/currency";
import * as s from "../../db/schema";
import { decryptToken, encryptToken } from "../crypto";
import type { Db } from "../env";
import { isDevelopment } from "../identity";
import { fakeProvider } from "../providers/fake";
import { plaidProvider } from "../providers/plaid";
import { plaidSettings } from "../providers/plaid/client";
import {
  ProviderError,
  type LinkResult,
  type LinkSession,
  type ProviderConnection,
  type ProviderContext,
  type PullProvider,
  type SyncPage,
} from "../providers/types";
import { type SyncParams, type SyncReason, workflowStarter } from "../workflows/start";
import { type ApplyResult, applyBankPage } from "./bankSync";
import { conflict, invalid, notFound } from "./errors";
import { refuseWhileFollowing } from "./followYnab";
import { accountInPlan } from "./lookups";
import { planBankSettings } from "./settings";

/** The most pages one sync takes, so a provider that never says it's done can't run forever. */
const MAX_PAGES = 50;

export interface ConnectionContext {
  env: Env;
  db: Db;
  plan: s.Plan;
  /** Who did it; null for the cron and webhooks. */
  userId: string | null;
  now: number;
  /** The address Allot is served at, when there's a request: Plaid's webhook and OAuth redirect come from it. */
  origin?: string | null;
}

export type PullProviderName = PullProvider["name"];

/**
 * What a provider is told for a plan: its currency (amounts that don't name one are in it), the
 * household's bank country (the banks offered when linking) and time zone.
 */
async function providerContext(ctx: Omit<ConnectionContext, "plan">, planId: string): Promise<ProviderContext> {
  const settings = await planBankSettings(ctx.db, planId);
  return { env: ctx.env, db: ctx.db, now: ctx.now, userId: ctx.userId, origin: ctx.origin ?? null, ...settings };
}

/** The provider for a connection. The Fake bank exists only in development; Plaid needs its secrets. */
export function pullProvider(env: Env, name: string): PullProvider {
  if (name === "fake" && isDevelopment(env)) return fakeProvider;
  if (name === "plaid" && plaidSettings(env)) return plaidProvider;
  throw invalid(
    "provider_unavailable",
    "Bank syncing isn't set up. You can still enter transactions or import a file from your bank.",
  );
}

/** Which providers can link here, for the Link a bank dialog. */
export function availableProviders(env: Env): PullProviderName[] {
  return [...(plaidSettings(env) ? (["plaid"] as const) : []), ...(isDevelopment(env) ? (["fake"] as const) : [])];
}

function log(ctx: ConnectionContext, action: string, summary: string): BatchItem<"sqlite"> {
  return ctx.db.insert(s.activityLog).values({
    id: ulid(ctx.now),
    householdId: ctx.plan.householdId,
    planId: ctx.plan.id,
    actorUserId: ctx.userId,
    at: ctx.now,
    action,
    summary,
    undo: { changes: [] },
    undoable: false,
  });
}

/** YNAB already brings in what a bank would (technical design §10.6). */
const BANK_WAITS = "its transactions come from there and not from a bank";

export async function startLink(
  ctx: ConnectionContext,
  providerName: string,
): Promise<LinkSession & { provider: PullProviderName }> {
  const provider = pullProvider(ctx.env, providerName);
  await refuseWhileFollowing(ctx.db, ctx.plan, BANK_WAITS);
  return {
    ...(await provider.createLinkSession(await providerContext(ctx, ctx.plan.id), { mode: "new" })),
    provider: provider.name,
  };
}

async function connectionInPlan(ctx: ConnectionContext, connectionId: string) {
  const connection = await ctx.db.query.connections.findFirst({
    where: and(eq(s.connections.id, connectionId), eq(s.connections.planId, ctx.plan.id)),
  });
  if (!connection) throw notFound("connection_not_found", "This bank link isn't in the plan.");
  return connection;
}

async function providerConnection(env: Env, connection: s.Connection): Promise<ProviderConnection> {
  if (!connection.accessTokenEnc)
    throw conflict("connection_stopped", `${connection.institutionName} has no stored login.`);
  return {
    id: connection.id,
    providerItemId: connection.providerItemId,
    accessToken: await decryptToken(env, connection.id, connection.accessTokenEnc),
    cursor: connection.cursor,
  };
}

/**
 * Signing in again, or adding the accounts the bank has added (Plaid's update mode, §9.4): a link
 * session for the existing login. It never makes a new connection.
 */
export async function startUpdateLink(
  ctx: ConnectionContext,
  connectionId: string,
  newAccounts: boolean,
): Promise<LinkSession & { provider: PullProviderName }> {
  const connection = await connectionInPlan(ctx, connectionId);
  if (connection.status === "removed" || connection.status === "revoked") {
    throw conflict("connection_stopped", `${connection.institutionName} has to be linked again as a new link.`);
  }
  const provider = pullProvider(ctx.env, connection.provider);
  const session = await provider.createLinkSession(await providerContext(ctx, ctx.plan.id), {
    mode: "update",
    connection: await providerConnection(ctx.env, connection),
    newAccounts,
  });
  return { ...session, provider: provider.name };
}

/**
 * After update mode succeeds: the login works again, so the status goes back to ok (a paused link
 * stays paused), the bank's accounts are read again (new ones appear, feeding nothing), and it syncs.
 */
export async function finishUpdateLink(
  ctx: ConnectionContext,
  connectionId: string,
  workflow: Workflow<SyncParams> | null = null,
): Promise<SyncRequest | null> {
  const connection = await connectionInPlan(ctx, connectionId);
  if (connection.status === "removed" || connection.status === "revoked") {
    throw conflict("connection_stopped", `${connection.institutionName} has to be linked again as a new link.`);
  }
  const provider = pullProvider(ctx.env, connection.provider);
  const ref = await providerConnection(ctx.env, connection);
  const { accounts, balances } = await provider.accounts(await providerContext(ctx, ctx.plan.id), ref);
  await saveAccounts(ctx.db, connection.id, accounts, balances, ctx.now);
  const paused = connection.status === "paused";
  await ctx.db.batch([
    ctx.db
      .update(s.connections)
      .set({
        ...(paused ? {} : { status: "ok" as const, statusDetail: null }),
        newAccountsAt: null,
        updatedAt: ctx.now,
      })
      .where(eq(s.connections.id, connection.id)),
    log(ctx, "connection.relink", `Signed in to ${connection.institutionName} again`),
  ]);
  return paused ? null : requestSync(ctx, connection.id, workflow, "relink");
}

export interface LinkedAccount {
  connectionAccountId: string;
  providerAccountId: string;
  name: string;
  mask: string | null;
  type: string | null;
  subtype: string | null;
  /** The bank's balance at linking, Allot's sign; null if the bank didn't give one. */
  balanceCurrent: number | null;
  /** The account's currency when it isn't the plan's: it can't feed an Allot account. */
  otherCurrency: string | null;
}

/** Stores a new link and its bank accounts. None feeds an Allot account until `linkAccount`. */
export async function completeLink(
  ctx: ConnectionContext,
  providerName: string,
  result: LinkResult,
): Promise<{ connectionId: string; institutionName: string; accounts: LinkedAccount[] }> {
  const provider = pullProvider(ctx.env, providerName);
  // Before exchanging: the same login linked again would be a second Item, billed and counted against
  // Plaid's cap of 10, even if removed straight after.
  await refuseDuplicateLink(ctx, provider.name, result);
  const providerCtx = await providerContext(ctx, ctx.plan.id);
  const { connection, accounts } = await provider.completeLink(providerCtx, result);
  if (result.linkSessionId)
    console.log(
      JSON.stringify({
        link: provider.name,
        link_session_id: result.linkSessionId,
        item_id: connection.providerItemId,
      }),
    );
  const existing = await ctx.db.query.connections.findFirst({
    where: and(eq(s.connections.provider, provider.name), eq(s.connections.providerItemId, connection.providerItemId)),
  });
  if (existing) throw conflict("connection_exists", `${connection.institutionName} is already linked.`);

  const connectionId = ulid(ctx.now);
  // Balances now, so a new Allot account can start from the bank's balance.
  const current = await provider.accounts(providerCtx, {
    id: connectionId,
    providerItemId: connection.providerItemId,
    accessToken: connection.accessToken,
    cursor: null,
  });
  const balanceOf = new Map(current.balances.map((b) => [b.providerAccountId, b]));
  const rows = accounts.map((a) => accountRow(connectionId, a, balanceOf.get(a.providerAccountId) ?? null, ctx.now));
  await ctx.db.batch([
    ctx.db.insert(s.connections).values({
      id: connectionId,
      planId: ctx.plan.id,
      provider: provider.name,
      providerItemId: connection.providerItemId,
      institutionId: connection.institutionId,
      institutionName: connection.institutionName,
      accessTokenEnc: await encryptToken(ctx.env, connectionId, connection.accessToken),
      createdBy: ctx.userId,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    }),
    ...rows.map((row) => ctx.db.insert(s.connectionAccounts).values(row)),
    log(ctx, "connection.link", `Linked ${connection.institutionName}`),
  ]);
  return {
    connectionId,
    institutionName: connection.institutionName,
    accounts: rows.map((r) => ({
      connectionAccountId: r.id,
      providerAccountId: r.providerAccountId,
      name: r.name,
      mask: r.mask,
      type: r.type,
      subtype: r.subtype ?? null,
      balanceCurrent: r.balanceCurrent ?? null,
      otherCurrency: otherCurrency(r.currency, ctx.plan.currency),
    })),
  };
}

/**
 * Refuses a new link to a bank the household already links, when one of the accounts chosen has the
 * same last digits as an account of that link (Plaid's advice for preventing duplicate Items). Two of
 * us at the same bank, with different accounts, is fine. A removed link doesn't count.
 */
async function refuseDuplicateLink(ctx: ConnectionContext, providerName: PullProviderName, result: LinkResult) {
  const masks = new Set((result.accountMasks ?? []).filter((m) => m.length > 0));
  if (!result.institutionId || masks.size === 0) return;
  const rows = await ctx.db
    .select({ institutionName: s.connections.institutionName, mask: s.connectionAccounts.mask })
    .from(s.connections)
    .innerJoin(s.plans, eq(s.plans.id, s.connections.planId))
    .innerJoin(s.connectionAccounts, eq(s.connectionAccounts.connectionId, s.connections.id))
    .where(
      and(
        eq(s.plans.householdId, ctx.plan.householdId),
        eq(s.connections.provider, providerName),
        eq(s.connections.institutionId, result.institutionId),
        ne(s.connections.status, "removed"),
      ),
    );
  const same = rows.find((r) => r.mask !== null && masks.has(r.mask));
  if (same) {
    throw conflict(
      "connection_exists",
      `${same.institutionName} is already linked, with the account ending ${same.mask}. If it stopped syncing, use Sign in again on Bank links instead of linking it again.`,
    );
  }
}

function accountRow(
  connectionId: string,
  a: ProviderAccount,
  balance: ProviderBalance | null,
  now: number,
): typeof s.connectionAccounts.$inferInsert & { id: string; mask: string | null; type: string | null } {
  return {
    id: ulid(now),
    connectionId,
    providerAccountId: a.providerAccountId,
    name: a.name,
    mask: a.mask ?? null,
    type: a.type ?? null,
    subtype: a.subtype ?? null,
    currency: a.currency ?? null,
    balanceCurrent: balance?.current ?? null,
    balanceAvailable: balance?.available ?? null,
    balanceAt: balance?.asOf ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

async function connectionAccountInPlan(db: Db, planId: string, connectionAccountId: string) {
  const [found] = await db
    .select({ account: s.connectionAccounts, connection: s.connections })
    .from(s.connectionAccounts)
    .innerJoin(s.connections, eq(s.connections.id, s.connectionAccounts.connectionId))
    .where(and(eq(s.connectionAccounts.id, connectionAccountId), eq(s.connections.planId, planId)));
  if (!found) throw notFound("bank_account_not_found", "This bank account isn't linked to the plan.");
  return found;
}

/**
 * Makes a bank account feed an Allot account from `activeFrom`. Whatever fed that account before stops
 * on that date, and so does anything this bank account fed: one source per account, one account per
 * source (§9.1). Answers the date it starts from.
 */
export async function linkAccount(
  ctx: ConnectionContext,
  connectionAccountId: string,
  input: { accountId: string; activeFrom: string },
) {
  await refuseWhileFollowing(ctx.db, ctx.plan, BANK_WAITS);
  const { account: bankAccount, connection } = await connectionAccountInPlan(ctx.db, ctx.plan.id, connectionAccountId);
  const account = await accountInPlan(ctx.db, ctx.plan.id, input.accountId);
  if (account.closed)
    throw invalid("account_closed", `${account.name} is closed. Reopen it to link a bank account to it.`);
  const foreign = otherCurrency(bankAccount.currency, ctx.plan.currency);
  if (foreign) {
    throw invalid(
      "other_currency",
      `${bankAccount.name} is in ${currencyName(foreign)}. Allot can only follow bank accounts in ${currencyName(ctx.plan.currency)}.`,
    );
  }
  const current = await ctx.db.query.accountSources.findFirst({
    where: and(eq(s.accountSources.accountId, account.id), isNull(s.accountSources.activeTo)),
  });
  if (current?.connectionAccountId === connectionAccountId)
    return { accountSourceId: current.id, activeFrom: current.activeFrom };
  // The first bank of an account from YNAB takes over where YNAB's data ends, however late it's linked (§9.7).
  const [ynab] = await ctx.db.select({ from: takesOverFrom }).from(s.accounts).where(eq(s.accounts.id, account.id));
  const activeFrom = ynab?.from ?? input.activeFrom;
  const id = ulid(ctx.now);
  const today = todayIn((await planBankSettings(ctx.db, ctx.plan.id)).timeZone, ctx.now);
  await ctx.db.batch([
    // Closing first frees the one-active-source index for the new row.
    ctx.db
      .update(s.accountSources)
      .set({ activeTo: activeFrom, updatedAt: ctx.now })
      .where(and(eq(s.accountSources.accountId, account.id), isNull(s.accountSources.activeTo))),
    ctx.db
      .update(s.accountSources)
      .set({ activeTo: activeFrom, updatedAt: ctx.now })
      .where(and(eq(s.accountSources.connectionAccountId, connectionAccountId), isNull(s.accountSources.activeTo))),
    ctx.db
      .insert(s.accountSources)
      .values({ id, accountId: account.id, connectionAccountId, activeFrom, createdAt: ctx.now, updatedAt: ctx.now }),
    log(
      ctx,
      "connection.account",
      `Transactions from ${connection.institutionName} ${bankAccount.name} now go to ${account.name}, starting ${dayLabel(activeFrom, today)}`,
    ),
    // A link that has synced already passed over what this account needs from before today, so it reads again
    // from the start: what it sent before is known by its IDs.
    ...((ynab?.from || activeFrom < today) && connection.cursor !== null
      ? [
          ctx.db
            .update(s.connections)
            .set({ cursor: null, updatedAt: ctx.now })
            .where(eq(s.connections.id, connection.id)),
        ]
      : []),
  ]);
  return { accountSourceId: id, activeFrom };
}

/** Stops a bank account feeding its Allot account from `activeTo`. Its transactions stay. */
export async function unlinkAccount(ctx: ConnectionContext, connectionAccountId: string, activeTo: string) {
  const { account: bankAccount, connection } = await connectionAccountInPlan(ctx.db, ctx.plan.id, connectionAccountId);
  await ctx.db.batch([
    ctx.db
      .update(s.accountSources)
      .set({ activeTo, updatedAt: ctx.now })
      .where(and(eq(s.accountSources.connectionAccountId, connectionAccountId), isNull(s.accountSources.activeTo))),
    log(
      ctx,
      "connection.account",
      `Stopped bringing in transactions from ${connection.institutionName} ${bankAccount.name}`,
    ),
  ]);
}

export interface SyncResult {
  status: s.ConnectionStatus;
  pages: number;
  totals: Omit<ApplyResult, "activityId" | "vanishedPending" | "leftOut">;
  vanishedPending: string[];
  /** Set when the sync stopped: what the provider said. */
  error: { kind: ProviderError["kind"]; message: string } | null;
}

const STATUS_FOR: Record<ProviderError["kind"], s.ConnectionStatus> = {
  login_required: "login_required",
  revoked: "revoked",
  rate_limited: "error",
  unavailable: "error",
  invalid: "error",
};

type SyncContext = Omit<ConnectionContext, "plan">;

/** Statuses that never sync: the person stopped it, or the login is gone. */
const STOPPED: ReadonlySet<s.ConnectionStatus> = new Set(["paused", "removed", "revoked"]);

async function syncable(ctx: SyncContext, connectionId: string) {
  const connection = await ctx.db.query.connections.findFirst({ where: eq(s.connections.id, connectionId) });
  if (!connection) throw notFound("connection_not_found", "This bank link doesn't exist.");
  if (STOPPED.has(connection.status))
    throw conflict("connection_stopped", `${connection.institutionName} isn't syncing.`);
  return {
    connection,
    provider: pullProvider(ctx.env, connection.provider),
    providerCtx: await providerContext(ctx, connection.planId),
  };
}

/** Records why a sync stopped, as the connection's status (§9.3). */
async function recordFailure(
  ctx: SyncContext,
  connectionId: string,
  err: ProviderError | { kind: ProviderError["kind"]; message: string; detail: string | null },
) {
  const status = STATUS_FOR[err.kind];
  await ctx.db
    .update(s.connections)
    .set({ status, statusDetail: err.detail ?? err.message, lastAttemptAt: ctx.now, updatedAt: ctx.now })
    .where(eq(s.connections.id, connectionId));
  return status;
}

/**
 * One step of a sync: fetches the page after the saved cursor. Retryable provider errors are thrown
 * (the Workflow step tries again later); the others set the connection's status and stop the sync.
 * `fromCursor` lets the apply step check nothing else moved the cursor meanwhile.
 */
export type FetchedPage =
  | { kind: "page"; fromCursor: string | null; page: SyncPage }
  | { kind: "stopped"; status: s.ConnectionStatus; error: { kind: ProviderError["kind"]; message: string } };

export async function fetchSyncPage(ctx: SyncContext, connectionId: string): Promise<FetchedPage> {
  const { connection, provider, providerCtx } = await syncable(ctx, connectionId);
  try {
    const page = await provider.syncPage(providerCtx, await providerConnection(ctx.env, connection));
    return { kind: "page", fromCursor: connection.cursor, page };
  } catch (err) {
    if (!(err instanceof ProviderError) || err.retryable) throw err;
    const status = await recordFailure(ctx, connectionId, err);
    return { kind: "stopped", status, error: { kind: err.kind, message: err.message } };
  }
}

/**
 * The next step: applies a fetched page with its cursor (§9.2). If the cursor isn't where the page
 * started (another sync got there first, or this step already ran and is being tried again), it
 * applies nothing and the caller fetches again from the saved cursor. So a step stopped for CPU and
 * retried can't apply a page twice.
 */
export async function applySyncPage(
  ctx: SyncContext,
  connectionId: string,
  fetched: { fromCursor: string | null; page: SyncPage },
): Promise<{ applied: ApplyResult | null; hasMore: boolean }> {
  const connection = await ctx.db.query.connections.findFirst({ where: eq(s.connections.id, connectionId) });
  if (!connection || STOPPED.has(connection.status)) return { applied: null, hasMore: false };
  if (connection.cursor !== fetched.fromCursor) return { applied: null, hasMore: true };
  const plan = await ctx.db.query.plans.findFirst({
    columns: { currency: true },
    where: eq(s.plans.id, connection.planId),
  });
  const { page, left } = withoutOtherCurrencies(fetched.page, plan?.currency ?? "CAD");
  const applied = await applyBankPage({ db: ctx.db, connectionId, now: ctx.now, userId: ctx.userId }, page);
  return {
    applied: applied && left > 0 ? { ...applied, ignored: applied.ignored + left } : applied,
    hasMore: fetched.page.hasMore,
  };
}

/**
 * Leaves out transactions in another currency than the plan's: Allot never converts (product plan
 * §11), and their amounts would count as the plan's money. The cursor still moves past them. Removals
 * stay, since a removed ID Allot never stored changes nothing.
 */
export function withoutOtherCurrencies(page: SyncPage, planCurrency: string): { page: SyncPage; left: number } {
  const keep = (t: BankTxn) => !otherCurrency(t.currency, planCurrency);
  const added = page.added.filter(keep);
  const modified = page.modified.filter(keep);
  const left = page.added.length - added.length + (page.modified.length - modified.length);
  return { page: left === 0 ? page : { ...page, added, modified }, left };
}

/** The last step: the bank's accounts and balances, and the connection back to ok. */
export async function finishSync(
  ctx: SyncContext,
  connectionId: string,
): Promise<{ status: s.ConnectionStatus; error: { kind: ProviderError["kind"]; message: string } | null }> {
  const { connection, provider, providerCtx } = await syncable(ctx, connectionId);
  try {
    const { accounts, balances } = await provider.accounts(providerCtx, await providerConnection(ctx.env, connection));
    await saveAccounts(ctx.db, connection.id, accounts, balances, ctx.now);
  } catch (err) {
    if (!(err instanceof ProviderError) || err.retryable) throw err;
    const status = await recordFailure(ctx, connectionId, err);
    return { status, error: { kind: err.kind, message: err.message } };
  }
  await ctx.db
    .update(s.connections)
    .set({ status: "ok", statusDetail: null, lastAttemptAt: ctx.now, updatedAt: ctx.now })
    .where(eq(s.connections.id, connection.id));
  return { status: "ok", error: null };
}

/** A sync that still failed after its retries: the connection shows the error and Sync now (§9.3). */
export async function failSync(ctx: SyncContext, connectionId: string, message: string) {
  return recordFailure(ctx, connectionId, { kind: "unavailable", message, detail: message.slice(0, 200) });
}

const emptyTotals = () => ({
  inserted: 0,
  posted: 0,
  matched: 0,
  modified: 0,
  removed: 0,
  unmatched: 0,
  flagged: 0,
  skipped: 0,
  duplicates: 0,
  beforeStart: 0,
  ignored: 0,
});

/**
 * Syncs a connection within one request: the same steps as the `SyncConnection` Workflow, in a loop.
 * Used for the Fake bank (whose syncs are quick and someone is waiting), in tests, and where no
 * Workflow is available. A retryable error ends it with status `error` instead of retrying.
 */
export async function syncConnection(ctx: SyncContext, connectionId: string): Promise<SyncResult> {
  await syncable(ctx, connectionId);
  const totals = emptyTotals();
  const vanishedPending: string[] = [];
  let pages = 0;
  try {
    for (let attempts = 0; attempts < MAX_PAGES; attempts++) {
      const fetched = await fetchSyncPage(ctx, connectionId);
      if (fetched.kind === "stopped")
        return { status: fetched.status, pages, totals, vanishedPending, error: fetched.error };
      const { applied, hasMore } = await applySyncPage(ctx, connectionId, fetched);
      if (applied) {
        pages++;
        for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += applied[key];
        vanishedPending.push(...applied.vanishedPending);
      }
      if (!hasMore) break;
    }
    const finished = await finishSync(ctx, connectionId);
    return { status: finished.status, pages, totals, vanishedPending, error: finished.error };
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err;
    const status = await recordFailure(ctx, connectionId, err);
    return { status, pages, totals, vanishedPending, error: { kind: err.kind, message: err.message } };
  }
}

/** What asking for a sync gives: the result when it ran within the request, or that it started in the background. */
export type SyncRequest =
  | ({ background: false } & SyncResult)
  | { background: true; started: "started" | "already_started" };

/**
 * Asks for a sync (§9.3). The Fake bank, and anywhere without the Workflow (tests), sync within the
 * request. A real bank syncs in the background as a `SyncConnection` instance; for Sync now it first
 * asks the bank for new data (Plaid's /transactions/refresh), whose webhook later brings anything
 * that wasn't ready yet.
 */
export async function requestSync(
  ctx: SyncContext,
  connectionId: string,
  workflow: Workflow<SyncParams> | null,
  reason: SyncReason,
): Promise<SyncRequest> {
  const { connection, provider, providerCtx } = await syncable(ctx, connectionId);
  if (!workflow || connection.provider === "fake")
    return { background: false, ...(await syncConnection(ctx, connectionId)) };
  if (reason === "sync_now") {
    try {
      await provider.refresh(providerCtx, await providerConnection(ctx.env, connection));
    } catch (err) {
      // A login problem shows at once; anything else, the sync below finds out about.
      if (!(err instanceof ProviderError)) throw err;
      if (err.kind === "login_required" || err.kind === "revoked") {
        const status = await recordFailure(ctx, connectionId, err);
        return {
          background: false,
          status,
          pages: 0,
          totals: emptyTotals(),
          vanishedPending: [],
          error: { kind: err.kind, message: err.message },
        };
      }
    }
  }
  return { background: true, started: await workflowStarter(workflow).start(connectionId, reason) };
}

/** "Sync now", for one of the plan's own bank links. */
export async function syncNow(
  ctx: ConnectionContext,
  connectionId: string,
  workflow: Workflow<SyncParams> | null,
): Promise<SyncRequest> {
  const connection = await connectionInPlan(ctx, connectionId);
  return requestSync(ctx, connection.id, workflow, "sync_now");
}

/** Keeps the bank's accounts current: names, masks and balances, and any it has added. */
async function saveAccounts(
  db: Db,
  connectionId: string,
  accounts: ProviderAccount[],
  balances: ProviderBalance[],
  now: number,
) {
  if (accounts.length === 0) return;
  const balanceOf = new Map(balances.map((b) => [b.providerAccountId, b]));
  const statements: BatchItem<"sqlite">[] = accounts.map((a) => {
    const row = accountRow(connectionId, a, balanceOf.get(a.providerAccountId) ?? null, now);
    return db
      .insert(s.connectionAccounts)
      .values(row)
      .onConflictDoUpdate({
        target: [s.connectionAccounts.connectionId, s.connectionAccounts.providerAccountId],
        set: {
          name: row.name,
          mask: row.mask,
          type: row.type,
          subtype: row.subtype,
          currency: row.currency,
          balanceCurrent: row.balanceCurrent,
          balanceAvailable: row.balanceAvailable,
          balanceAt: row.balanceAt,
          updatedAt: now,
        },
      });
  });
  await db.batch(statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
}

// ---- Stopping, resuming and removing a link (technical design §9.4, decided T3) ----

/**
 * "Stop syncing": no syncs and webhooks ignored, the stored login and cursor kept. What each bank
 * account feeds is kept too, so Resume carries on from the saved cursor and nothing in between is lost.
 * (T3 unlinks the accounts on both choices; keeping the feeds on a pause is what makes Resume lose
 * nothing, and with no syncs the accounts already carry on as manual or file-import accounts.)
 */
export async function pauseConnection(ctx: ConnectionContext, connectionId: string) {
  const connection = await connectionInPlan(ctx, connectionId);
  if (connection.status === "removed")
    throw conflict("connection_stopped", `${connection.institutionName} was removed.`);
  if (connection.status === "paused") return;
  await ctx.db.batch([
    ctx.db
      .update(s.connections)
      .set({ status: "paused", updatedAt: ctx.now })
      .where(eq(s.connections.id, connection.id)),
    log(ctx, "connection.pause", `Paused syncing ${connection.institutionName}`),
  ]);
}

/** "Resume": back to ok and a sync from the saved cursor. If the login lapsed meanwhile, the sync says so. */
export async function resumeConnection(
  ctx: ConnectionContext,
  connectionId: string,
  workflow: Workflow<SyncParams> | null,
): Promise<SyncRequest> {
  const connection = await connectionInPlan(ctx, connectionId);
  if (connection.status !== "paused")
    throw conflict("connection_not_paused", `${connection.institutionName} isn't paused.`);
  await ctx.db.batch([
    ctx.db
      .update(s.connections)
      .set({ status: "ok", statusDetail: null, updatedAt: ctx.now })
      .where(eq(s.connections.id, connection.id)),
    log(ctx, "connection.resume", `Resumed syncing ${connection.institutionName}`),
  ]);
  return requestSync(ctx, connection.id, workflow, "sync_now");
}

/**
 * "Remove the link at Plaid" (T3): the provider's removal must succeed first; on failure nothing
 * changes and the error is shown. Then the stored login is deleted, the status set to `removed` (the
 * row stays for the Item count and history), and its bank accounts stop feeding their Allot accounts
 * from today. Their transactions stay. A login the bank already dropped counts as removed.
 */
export async function removeConnection(ctx: ConnectionContext, connectionId: string) {
  const connection = await connectionInPlan(ctx, connectionId);
  if (connection.status === "removed") return;
  if (connection.accessTokenEnc) {
    const provider = pullProvider(ctx.env, connection.provider);
    try {
      await provider.remove(await providerContext(ctx, ctx.plan.id), await providerConnection(ctx.env, connection));
    } catch (err) {
      if (!(err instanceof ProviderError && err.kind === "revoked")) throw err;
    }
  }
  const bankAccounts = await ctx.db.query.connectionAccounts.findMany({
    columns: { id: true },
    where: eq(s.connectionAccounts.connectionId, connection.id),
  });
  const today = todayIn((await planBankSettings(ctx.db, ctx.plan.id)).timeZone, ctx.now);
  await ctx.db.batch([
    ctx.db
      .update(s.connections)
      .set({
        status: "removed",
        statusDetail: null,
        accessTokenEnc: null,
        newAccountsAt: null,
        removedAt: ctx.now,
        updatedAt: ctx.now,
      })
      .where(eq(s.connections.id, connection.id)),
    ...(bankAccounts.length > 0
      ? [
          ctx.db
            .update(s.accountSources)
            .set({ activeTo: today, updatedAt: ctx.now })
            .where(
              and(
                inArray(
                  s.accountSources.connectionAccountId,
                  bankAccounts.map((a) => a.id),
                ),
                isNull(s.accountSources.activeTo),
              ),
            ),
        ]
      : []),
    log(ctx, "connection.remove", `Removed the link to ${connection.institutionName}`),
  ]);
}

/** Plaid's cap on Production Items for this app (§9.4). Removed Items still count. */
export const PLAID_ITEM_LIMIT = 10;

/** Plaid links the household has ever made, in every plan and status, against the cap. */
export async function plaidItemCount(db: Db, householdId: string) {
  const [row] = await db
    .select({ used: count() })
    .from(s.connections)
    .innerJoin(s.plans, eq(s.plans.id, s.connections.planId))
    .where(and(eq(s.plans.householdId, householdId), eq(s.connections.provider, "plaid")));
  return { used: row?.used ?? 0, limit: PLAID_ITEM_LIMIT };
}

/** The plan's connections with their bank accounts and what each feeds. A closed account isn't fed (`loadFeeds`). */
export async function listConnections(db: Db, plan: Pick<s.Plan, "id" | "currency">) {
  const planId = plan.id;
  // A file import's connection isn't a bank link.
  const connections = await db.query.connections.findMany({
    where: and(
      eq(s.connections.planId, planId),
      ne(s.connections.status, "removed"),
      ne(s.connections.provider, "file"),
    ),
  });
  if (connections.length === 0) return [];
  const rows = await db
    .select({
      bank: s.connectionAccounts,
      accountId: s.accountSources.accountId,
      activeFrom: s.accountSources.activeFrom,
    })
    .from(s.connectionAccounts)
    .innerJoin(s.connections, eq(s.connections.id, s.connectionAccounts.connectionId))
    .leftJoin(
      s.accountSources,
      and(
        eq(s.accountSources.connectionAccountId, s.connectionAccounts.id),
        isNull(s.accountSources.activeTo),
        sql`not exists (select 1 from accounts a where a.id = ${s.accountSources.accountId} and a.closed = 1)`,
      ),
    )
    .where(eq(s.connections.planId, planId));
  return connections.map((c) => ({
    id: c.id,
    provider: c.provider,
    institutionName: c.institutionName,
    status: c.status,
    statusDetail: c.statusDetail,
    lastSyncedAt: c.lastSyncedAt,
    lastAttemptAt: c.lastAttemptAt,
    newAccountsAt: c.newAccountsAt,
    accounts: rows
      .filter((r) => r.bank.connectionId === c.id)
      .map((r) => ({
        connectionAccountId: r.bank.id,
        name: r.bank.name,
        mask: r.bank.mask,
        type: r.bank.type,
        otherCurrency: otherCurrency(r.bank.currency, plan.currency),
        balanceCurrent: r.bank.balanceCurrent,
        balanceAvailable: r.bank.balanceAvailable,
        balanceAt: r.bank.balanceAt,
        accountId: r.accountId,
        activeFrom: r.activeFrom,
      })),
  }));
}
