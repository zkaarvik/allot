/**
 * Applies one page of bank data to a plan (technical design §9.2). Every source ends here: a pull
 * provider's sync page, or a push batch from the extension or a file.
 *
 * It reads what the page could touch, asks `planPage` (domain/bank/apply.ts) what to do, turns that
 * into a change set, and writes it in one D1 batch with the plan revision claim, the totals, an activity
 * entry and the connection's new cursor. A page that fails leaves the cursor where it was, so it's sent
 * again; a page sent again adds nothing, because this source's IDs are already there.
 */
import { and, eq, gt, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { ulid } from "ulid";
import {
  type ExistingTxn,
  type Feed,
  type IdentifiedTxn,
  type PageAction,
  coverageGaps,
  linesForAmount,
  matchWindow,
  planPage,
  sourceKey,
} from "../../domain/bank/apply";
import { type BankTxn, withProviderTxnIds } from "../../domain/bank/types";
import { bankNameKey, cleanName } from "../../domain/bankNames";
import { monthOf, todayIn } from "../../domain/months";
import { matchSchedules } from "../../domain/schedule";
import { plural } from "../../domain/words";
import { householdTimeZone } from "./settings";
import * as s from "../../db/schema";
import { among, chunks } from "../chunks";
import type { Db } from "../env";
import { bankStart } from "./bankStart";
import { type RowChange, created, statementsFor, updated } from "./changes";
import { conflict, notFound } from "./errors";
import { stamp } from "./lookups";
import { rememberedPayees } from "./payeeNames";
import { advanced, occurrence, occurrenceContext, schedulesFor } from "./scheduled";
import { sharedChangesFromBank } from "./sharedItems";
import { totalsStatements } from "./totals";
import { isRevisionConflict } from "./write";

const ATTEMPTS = 3;

export interface BankPage {
  added: BankTxn[];
  modified?: BankTxn[];
  removed?: { providerTxnId: string }[];
  /** Push batches: the dates each bank account's transactions fully cover (§9.1). */
  coverage?: { providerAccountId: string; from: string; to: string }[];
  /** Pull providers: where the next page starts. Saved in the same batch. */
  nextCursor?: string;
}

export interface ApplyContext {
  db: Db;
  connectionId: string;
  /** Rows from a file import are `file`; everything else from a bank is `bank`. */
  source?: "bank" | "file";
  /** Unix milliseconds. Tests pass a fixed time. */
  now?: number;
  /** Who started it ("Sync now", a file); null for the daily cron and webhooks. */
  userId?: string | null;
  /** A file import's own feed, which runs beside any bank link (services/fileImport.ts). Otherwise the connection's sources. */
  feeds?: Feed[];
}

export interface ApplyResult {
  inserted: number;
  posted: number;
  matched: number;
  modified: number;
  removed: number;
  unmatched: number;
  flagged: number;
  skipped: number;
  /** Of the skipped: already in the account, and dated before the account's start. */
  duplicates: number;
  beforeStart: number;
  ignored: number;
  /** A file's rows left out for being like a transaction from another day: the row's ID, and that transaction. */
  leftOut: { providerTxnId: string; date: string; payee: string | null }[];
  /** Allot transactions whose pending bank transaction vanished: their account says so (§9.2). */
  vanishedPending: string[];
  activityId: string | null;
}

/** Splits a list for `IN (…)` lists that stay within D1's bound values. */

/** The name a new bank transaction's payee gets, unless someone gave it another: the bank's merchant name, else a clean name from its text. */
function payeeName(txn: BankTxn): string | null {
  const name = (txn.merchantName?.trim() || cleanName(txn.description)).replace(/\s+/g, " ").trim();
  return name ? name.slice(0, 200) : null;
}

/** An account that a bank account fed before the one it feeds now (`feed`), which it has fed since `since`. */
interface EarlierAccount {
  accountId: string;
  /** Nothing in a closed account changes, but what posted there still counts as here. */
  closed: boolean;
  feed: Feed;
  since: number;
  /** `feed` is the first bank of an account from YNAB, which takes everything from its start, whoever had it (§9.7). */
  takesAll: boolean;
}

/**
 * The feeds of a connection: each bank account with an active source and an open account, and where it starts.
 * Also the accounts those bank accounts fed before.
 */
async function loadFeeds(db: Db, connection: s.Connection): Promise<{ feeds: Feed[]; earlier: EarlierAccount[] }> {
  const rows = await db
    .select({
      providerAccountId: s.connectionAccounts.providerAccountId,
      connectionAccountId: s.connectionAccounts.id,
      accountId: s.accountSources.accountId,
      activeFrom: s.accountSources.activeFrom,
      since: s.accountSources.createdAt,
      accountYnabId: s.accounts.ynabId,
    })
    .from(s.accountSources)
    .innerJoin(s.connectionAccounts, eq(s.connectionAccounts.id, s.accountSources.connectionAccountId))
    .innerJoin(s.accounts, eq(s.accounts.id, s.accountSources.accountId))
    .where(
      and(
        eq(s.connectionAccounts.connectionId, connection.id),
        isNull(s.accountSources.activeTo),
        eq(s.accounts.planId, connection.planId),
        // Closing an account ends its source, but one closed by an earlier version, or by YNAB, can still have it.
        eq(s.accounts.closed, false),
      ),
    );
  if (rows.length === 0) return { feeds: [], earlier: [] };

  const ynabEnds = await bankStart(db, connection.planId);
  const earlierSources = await db
    .select({
      accountId: s.accountSources.accountId,
      connectionAccountId: s.accountSources.connectionAccountId,
      closed: s.accounts.closed,
    })
    .from(s.accountSources)
    .innerJoin(s.accounts, eq(s.accounts.id, s.accountSources.accountId))
    .where(
      and(
        or(
          among(
            s.accountSources.accountId,
            rows.map((r) => r.accountId),
          ),
          among(
            s.accountSources.connectionAccountId,
            rows.map((r) => r.connectionAccountId),
          ),
        ),
        isNotNull(s.accountSources.activeTo),
      ),
    );
  const switched = new Set(earlierSources.map((r) => r.accountId));

  const feeds = rows.map((r) => ({
    providerAccountId: r.providerAccountId,
    connectionAccountId: r.connectionAccountId,
    accountId: r.accountId,
    startDate: ynabEnds && ynabEnds > r.activeFrom ? ynabEnds : r.activeFrom,
    hasPreviousSource: switched.has(r.accountId) || (ynabEnds !== null && r.accountYnabId !== null),
  }));
  const fed = new Set(rows.map((r) => r.accountId));
  const earlier = new Map<string, EarlierAccount>();
  for (const { accountId, connectionAccountId, closed } of earlierSources) {
    const at = rows.findIndex((r) => r.connectionAccountId === connectionAccountId);
    if (at < 0) continue;
    const { since, accountYnabId, accountId: fedNow } = rows[at]!;
    const takesAll = ynabEnds !== null && accountYnabId !== null && !switched.has(fedNow);
    // In an account another of the banks feeds now, everything counts as here, unless the new one takes it all.
    if (fed.has(accountId) && !takesAll) continue;
    earlier.set(`${accountId}|${connectionAccountId}`, { accountId, closed, feed: feeds[at]!, since, takesAll });
  }
  return { feeds, earlier: [...earlier.values()] };
}

type LoadedRow = s.Transaction & { payeeName: string | null };

function toExisting(row: LoadedRow, leftBehind: ReadonlySet<string>): ExistingTxn {
  return {
    id: row.id,
    accountId: row.accountId,
    date: row.date,
    amount: row.amount,
    status: row.status,
    cleared: row.cleared,
    source: row.source,
    externalId: row.externalId,
    connectionAccountId: row.connectionAccountId,
    description: row.payeeName ?? row.payeeRaw,
    bankText: row.payeeRaw,
    payeeId: row.payeeId,
    scheduled: row.scheduledId !== null,
    isTransfer: row.transferTransactionId !== null,
    deleted: row.deletedAt !== null,
    leftBehind: leftBehind.has(row.id),
  };
}

/**
 * When each of these, by `sourceKey`, last went from pending to posted after `since`. Only the activity log says:
 * a transaction's `updatedAt` changes when a person edits it too.
 */
async function postedSince(db: Db, planId: string, since: number, keys: readonly string[]) {
  const change = (path: string) => sql`(c.value ->> ${sql.raw(`'$.${path}'`)})`;
  const key = sql<string>`${change("after.connectionAccountId")} || '|' || ${change("after.externalId")}`;
  const found = await db
    .select({ key, at: sql<number>`max(${s.activityLog.at})` })
    .from(s.activityLog)
    .innerJoin(sql`json_each(${s.activityLog.undo}, '$.changes') c`, sql`true`)
    .where(
      and(
        eq(s.activityLog.planId, planId),
        gt(s.activityLog.at, since),
        eq(s.activityLog.action, "bank.sync"),
        sql`${change("table")} = 'transactions'`,
        sql`${change("before.status")} = 'pending'`,
        sql`${change("after.status")} = 'posted'`,
        among(key, keys),
      ),
    )
    .groupBy(key);
  return new Map(found.map((f) => [f.key, f.at]));
}

/**
 * Everything in the fed accounts that the page could touch (see `PageInput.existing`), and what the accounts
 * the bank fed before still follow: transactions pending there, and ones changed there since, such as by posting.
 * A bank can send a page again, and those mustn't be added to the account it feeds now. Nor must what had posted
 * there before, which stays as it is: that's in `elsewhere` (see `PageInput.elsewhere`).
 *
 * An account that takes everything from its start (`takesAll`) gets what had posted there before as well, even if
 * a person changed it since, but not what posted there since. If another bank account feeds the old account now,
 * its rows are read anyway, and the ones that are sent again are in `leftBehind` (see `ExistingTxn.leftBehind`).
 */
async function loadExisting(
  db: Db,
  planId: string,
  feeds: readonly Feed[],
  earlier: readonly EarlierAccount[],
  ids: readonly string[],
  windows: Map<string, { from: string; to: string }>,
): Promise<{ rows: Map<string, LoadedRow>; elsewhere: Set<string>; leftBehind: Set<string> }> {
  const accountIds = [...new Set([...feeds, ...earlier].map((f) => f.accountId))];
  const fed = new Set(feeds.map((f) => f.accountId));
  const rows = new Map<string, LoadedRow>();
  const elsewhere = new Set<string>();
  const leftBehind = new Set<string>();
  const around = new Map(windows);
  const select = () =>
    db
      .select({ transaction: s.transactions, payeeName: s.payees.name })
      .from(s.transactions)
      .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId));

  // By ID, through the (account, source, external ID) index. A page's IDs and the fed accounts can be more
  // than D1's 100 bound values together, so each list goes as one.
  if (ids.length > 0) {
    const found = await select().where(
      and(
        among(s.transactions.accountId, accountIds),
        inArray(s.transactions.source, [...s.transactionSources]),
        among(s.transactions.externalId, ids),
      ),
    );
    const earlierOf = (t: s.Transaction) =>
      earlier.find((e) => e.accountId === t.accountId && e.feed.connectionAccountId === t.connectionAccountId);
    const keyOf = (t: s.Transaction) => sourceKey(t.connectionAccountId!, t.externalId!);
    // Rare: only when an account that takes everything is sent something changed in the old one since.
    const changed = found.flatMap(({ transaction: t }) => {
      const from = earlierOf(t);
      return from?.takesAll && t.status === "posted" && t.updatedAt > from.since
        ? [{ key: keyOf(t), since: from.since }]
        : [];
    });
    const posted =
      changed.length > 0
        ? await postedSince(
            db,
            planId,
            Math.min(...changed.map((c) => c.since)),
            changed.map((c) => c.key),
          )
        : new Map<string, number>();
    for (const { transaction: t, payeeName } of found) {
      const from = earlierOf(t);
      if (!from && !fed.has(t.accountId)) continue;
      if (from) {
        const pending = t.status === "pending" && t.deletedAt === null;
        // Whether the old account still follows it, rather than having had it posted before the change.
        const followed =
          pending ||
          (t.updatedAt > from.since &&
            (!from.takesAll || t.status === "pending" || (posted.get(keyOf(t)) ?? 0) > from.since));
        if (from.closed || !followed) {
          if (!pending && (followed || !from.takesAll)) elsewhere.add(keyOf(t));
          if (!fed.has(t.accountId)) continue;
          leftBehind.add(t.id);
        }
        // What its new amount may be the same as (`nowLikeAnother`).
        const window = windows.get(from.feed.accountId);
        if (window && !fed.has(t.accountId)) around.set(t.accountId, window);
      }
      rows.set(t.id, { ...t, payeeName });
    }
  }
  // By date, for matching and coverage, through the (account, date) index.
  for (const [accountId, window] of around) {
    const found = await select().where(
      and(
        eq(s.transactions.accountId, accountId),
        gte(s.transactions.date, window.from),
        lte(s.transactions.date, window.to),
        isNull(s.transactions.deletedAt),
        fed.has(accountId) ? undefined : isNull(s.transactions.connectionAccountId),
      ),
    );
    for (const r of found) rows.set(r.transaction.id, { ...r.transaction, payeeName: r.payeeName });
  }
  return { rows, elsewhere, leftBehind };
}

export async function applyBankPage(ctx: ApplyContext, page: BankPage): Promise<ApplyResult> {
  const { db } = ctx;
  const connection = await db.query.connections.findFirst({ where: eq(s.connections.id, ctx.connectionId) });
  if (!connection) throw notFound("connection_not_found", "This bank link doesn't exist.");
  const plan = await db.query.plans.findFirst({ where: eq(s.plans.id, connection.planId) });
  if (!plan) throw notFound("plan_not_found", "This plan doesn't exist.");

  const { feeds, earlier } = ctx.feeds ? { feeds: ctx.feeds, earlier: [] } : await loadFeeds(db, connection);
  const added = withProviderTxnIds(page.added);
  const modified = withProviderTxnIds(page.modified ?? []);
  const removedIn = page.removed ?? [];

  // Date windows per account: around the added and changed transactions for matching, and the covered dates.
  const windows = new Map<string, { from: string; to: string }>();
  const widen = (accountId: string, from: string, to: string) => {
    const w = windows.get(accountId);
    windows.set(accountId, { from: w && w.from < from ? w.from : from, to: w && w.to > to ? w.to : to });
  };
  const feedOf = new Map(feeds.map((f) => [f.providerAccountId, f]));
  for (const t of [...added, ...modified]) {
    const feed = feedOf.get(t.providerAccountId);
    if (!feed) continue;
    const { from, to } = matchWindow(t);
    widen(feed.accountId, from, to);
  }
  for (const c of page.coverage ?? []) {
    const feed = feedOf.get(c.providerAccountId);
    if (feed) widen(feed.accountId, c.from, c.to);
  }
  const ids = [
    ...new Set([
      ...added.flatMap((t) => [t.providerTxnId, ...(t.pendingProviderTxnId ? [t.pendingProviderTxnId] : [])]),
      ...modified.map((t) => t.providerTxnId),
      ...removedIn.map((r) => r.providerTxnId),
    ]),
  ];

  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const now = ctx.now ?? Date.now();
    const {
      rows: loaded,
      elsewhere,
      leftBehind,
    } = feeds.length > 0
      ? await loadExisting(db, plan.id, feeds, earlier, ids, windows)
      : { rows: new Map<string, LoadedRow>(), elsewhere: new Set<string>(), leftBehind: new Set<string>() };
    const existing = [...loaded.values()].map((row) => toExisting(row, leftBehind));
    const gaps = coverageGaps(feeds, page.coverage ?? [], added, existing);
    // The payees people gave the bank's names (product plan §5.4).
    const names = await rememberedPayees(
      db,
      connection.planId,
      added.map((t) => t.description),
    );
    const givenPayees = new Map(
      added.flatMap((t) => {
        const payeeId = names.get(bankNameKey(t.description) ?? "");
        return payeeId ? [[t.providerTxnId, payeeId] as const] : [];
      }),
    );
    const actions = planPage({
      feeds,
      added,
      modified,
      removed: [...removedIn, ...gaps.removed],
      existing,
      elsewhere,
      givenPayees,
    });
    for (const id of gaps.flagged) actions.push({ kind: "flag", existingId: id });

    const built = await buildChanges(db, connection.planId, ctx.source ?? "bank", actions, loaded, names, now);
    const counted = { ...tally(actions, built.vanishedPending), leftOut: leftOutOf(actions, loaded) };
    // Paired with a scheduled transaction rather than new.
    const result = { ...counted, inserted: counted.inserted - built.paired, matched: counted.matched + built.paired };

    const statements: BatchItem<"sqlite">[] = [];
    let activityId: string | null = null;
    if (built.changes.length > 0) {
      activityId = ulid(now);
      const [current] = await db
        .select({ revision: sql<number | null>`max(${s.planRevisions.revision})` })
        .from(s.planRevisions)
        .where(eq(s.planRevisions.planId, plan.id));
      const revision = current?.revision ?? 0;
      statements.push(
        db.insert(s.planRevisions).values({ planId: plan.id, revision: revision + 1, createdAt: now }),
        db
          .delete(s.planRevisions)
          .where(and(eq(s.planRevisions.planId, plan.id), lte(s.planRevisions.revision, revision))),
        ...statementsFor(db, built.changes),
        ...(await totalsStatements(
          db,
          plan.id,
          built.changes,
          monthOf(todayIn(await householdTimeZone(db, plan.householdId), now)),
        )),
        db.insert(s.activityLog).values({
          id: activityId,
          householdId: plan.householdId,
          planId: plan.id,
          actorUserId: ctx.userId ?? null,
          at: now,
          action: ctx.source === "file" ? "import.file" : "bank.sync",
          summary: summaryOf(connection.institutionName, result),
          undo: { changes: built.changes },
          // Undoing a sync would only bring the same transactions back on the next one; a file stays undone.
          undoable: ctx.source === "file",
        }),
      );
    }
    statements.push(
      db
        .update(s.connections)
        .set({
          ...(page.nextCursor !== undefined ? { cursor: page.nextCursor } : {}),
          lastSyncedAt: now,
          lastAttemptAt: now,
          updatedAt: now,
        })
        .where(eq(s.connections.id, connection.id)),
    );

    try {
      await db.batch(statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
      return { ...result, activityId };
    } catch (err) {
      if (attempt < ATTEMPTS && isRevisionConflict(err)) continue;
      if (isRevisionConflict(err))
        throw conflict(
          "plan_busy",
          `${plan.name} was changed at the same moment. ${ctx.source === "file" ? "Import the file again." : "The sync will try again."}`,
        );
      throw err;
    }
  }
  throw new Error("unreachable");
}

/** Row changes for the actions, and the transactions whose pending bank transaction vanished. */
async function buildChanges(
  db: Db,
  planId: string,
  source: "bank" | "file",
  actions: readonly PageAction[],
  loaded: Map<string, LoadedRow>,
  names: ReadonlyMap<string, string>,
  now: number,
): Promise<{ changes: RowChange[]; vanishedPending: string[]; paired: number }> {
  const changes: RowChange[] = [];
  const paired = await pairSchedules(db, planId, actions, now, changes);
  // Everything below is for the rest.
  actions = actions.filter((a) => a.kind !== "insert" || !paired.has(a.txn.providerTxnId));
  const vanishedPending: string[] = [];
  const touched = [
    ...new Set(
      actions.flatMap((a) =>
        a.kind === "post_pending" || a.kind === "match" || a.kind === "modify" ? [a.existingId] : [],
      ),
    ),
  ];
  const lines = new Map<string, s.TransactionLine[]>();
  for (const part of chunks(touched)) {
    for (const line of await db
      .select()
      .from(s.transactionLines)
      .where(inArray(s.transactionLines.transactionId, part))) {
      lines.set(line.transactionId, [...(lines.get(line.transactionId) ?? []), line]);
    }
  }
  /** The payee someone gave the bank's name. */
  const givenPayee = (txn: IdentifiedTxn) => names.get(bankNameKey(txn.description) ?? "") ?? null;
  const payeeIds = await payeesFor(
    db,
    planId,
    actions.flatMap((a) =>
      a.kind === "insert" && !givenPayee(a.txn) ? [payeeName(a.txn)].filter((n): n is string => n !== null) : [],
    ),
    now,
    changes,
  );

  /** The bank's data on an existing transaction, keeping what the person set. */
  const fillIn = (
    before: s.Transaction,
    txn: IdentifiedTxn,
    connectionAccountId: string | null,
    extra: Partial<s.Transaction> = {},
  ) => {
    const after: s.Transaction = {
      ...before,
      ...bankData(before, txn),
      ...(connectionAccountId ? { connectionAccountId } : {}),
      ...extra,
      updatedAt: now,
    };
    const own = lines.get(before.id) ?? [];
    const next = linesForAmount(own, after.amount);
    if (next.needsReview) after.needsReview = true;
    changes.push(updated("transactions", before, after));
    const month = monthOf(after.date);
    for (const line of next.lines) {
      const original = own.find((l) => l.id === line.id)!;
      if (original.amount !== line.amount || original.month !== month) {
        changes.push(updated("transaction_lines", original, { ...line, month, updatedAt: now }));
      }
    }
  };

  for (const action of actions) {
    const before = "existingId" in action ? loaded.get(action.existingId) : undefined;
    const row = before ? stripPayeeName(before) : undefined;
    switch (action.kind) {
      case "insert": {
        const { txn, feed } = action;
        const transaction: s.Transaction = {
          id: ulid(now),
          planId,
          accountId: feed.accountId,
          date: txn.date,
          amount: txn.amount,
          payeeId: givenPayee(txn) ?? payeeIds.get(payeeName(txn) ?? "") ?? null,
          payeeRaw: txn.description,
          memo: null,
          status: txn.pending ? "pending" : "posted",
          cleared: txn.pending ? "uncleared" : "cleared",
          needsReview: true,
          transferTransactionId: null,
          scheduledId: null,
          source,
          externalId: txn.providerTxnId,
          pendingExternalId: txn.pendingProviderTxnId ?? null,
          connectionAccountId: feed.connectionAccountId,
          vanishedAt: null,
          deletedAt: null,
          createdBy: null,
          ...stamp(now),
        };
        changes.push(created("transactions", transaction));
        const line: s.TransactionLine = {
          id: ulid(now),
          transactionId: transaction.id,
          planId,
          categoryId: null,
          amount: txn.amount,
          memo: null,
          month: monthOf(txn.date),
          ...stamp(now),
        };
        changes.push(created("transaction_lines", line));
        break;
      }
      case "post_pending":
        if (row)
          fillIn(row, action.txn, action.feed.connectionAccountId, {
            pendingExternalId: action.txn.pendingProviderTxnId ?? null,
            ...(action.review ? { needsReview: true } : {}),
          });
        break;
      case "match":
        if (row)
          fillIn(row, action.txn, action.feed.connectionAccountId, {
            pendingExternalId: action.txn.pendingProviderTxnId ?? null,
          });
        break;
      case "modify":
        if (row) fillIn(row, action.txn, null, action.review ? { needsReview: true } : {});
        break;
      case "remove":
        if (row) {
          // A pending one that vanished stays noted in its account until someone dismisses the note.
          changes.push(
            updated("transactions", row, {
              ...row,
              deletedAt: now,
              vanishedAt: action.wasPending ? now : null,
              updatedAt: now,
            }),
          );
          if (action.wasPending) vanishedPending.push(row.id);
        }
        break;
      case "unmatch":
        if (row) {
          changes.push(
            updated("transactions", row, {
              ...row,
              externalId: null,
              pendingExternalId: null,
              connectionAccountId: null,
              status: "posted",
              cleared: "uncleared",
              needsReview: true,
              updatedAt: now,
            }),
          );
        }
        break;
      case "flag":
        if (row && !row.needsReview)
          changes.push(updated("transactions", row, { ...row, needsReview: true, updatedAt: now }));
        break;
      case "skip":
      case "ignore":
        break;
    }
  }
  changes.push(...(await sharedChangesFromBank(db, changes, now)));
  return { changes, vanishedPending, paired: paired.size };
}

/**
 * Pairs new bank transactions with a scheduled one that isn't due yet (product plan §5.3): the schedule
 * is entered now, with the bank's date and text, and moves on to its next date. Answers the bank's IDs.
 */
async function pairSchedules(
  db: Db,
  planId: string,
  actions: readonly PageAction[],
  now: number,
  changes: RowChange[],
): Promise<Set<string>> {
  const inserts = new Map(actions.flatMap((a) => (a.kind === "insert" ? [[a.txn.providerTxnId, a] as const] : [])));
  if (inserts.size === 0) return new Set();
  const schedules = await schedulesFor(db, planId, [...new Set([...inserts.values()].map((a) => a.feed.accountId))]);
  if (schedules.length === 0) return new Set();
  const matched = matchSchedules(
    [...inserts.values()].map((a) => ({
      id: a.txn.providerTxnId,
      accountId: a.feed.accountId,
      date: a.txn.date,
      amount: a.txn.amount,
    })),
    schedules,
  );
  const context = matched.size > 0 ? await occurrenceContext(db, planId) : null;
  for (const schedule of schedules) {
    // Both sides of a scheduled transfer can come in one page.
    const own = [...matched].flatMap(([id, scheduleId]) => (scheduleId === schedule.id ? [inserts.get(id)!] : []));
    if (!context || own.length === 0) continue;
    for (const { transaction, lines } of occurrence({ id: planId }, schedule, own[0]!.txn.date, now, context)) {
      const bank = own.find((a) => a.feed.accountId === transaction.accountId);
      const row: s.Transaction = bank
        ? {
            ...transaction,
            payeeRaw: bank.txn.description,
            status: bank.txn.pending ? "pending" : "posted",
            cleared: bank.txn.pending ? "uncleared" : "cleared",
            externalId: bank.txn.providerTxnId,
            pendingExternalId: bank.txn.pendingProviderTxnId ?? null,
            connectionAccountId: bank.feed.connectionAccountId,
          }
        : transaction;
      changes.push(created("transactions", row), ...lines.map((l) => created("transaction_lines", l)));
    }
    changes.push(advanced(schedule, now));
  }
  return new Set(matched.keys());
}

/**
 * What a bank transaction sets on one already in Allot. The bank is the source of truth, for a reconciled
 * one too: that stays reconciled while its amount is what was compared, and is only cleared once it isn't.
 */
export function bankData(
  before: s.Transaction,
  txn: Pick<IdentifiedTxn, "date" | "amount" | "description" | "pending" | "providerTxnId">,
): Partial<s.Transaction> {
  const stillReconciled = before.cleared === "reconciled" && before.amount === txn.amount;
  return {
    payeeRaw: txn.description,
    externalId: txn.providerTxnId,
    // A transfer's two sides share a date, so a matched transfer keeps its own.
    date: before.transferTransactionId ? before.date : txn.date,
    amount: txn.amount,
    status: txn.pending ? "pending" : "posted",
    cleared: stillReconciled ? "reconciled" : txn.pending ? "uncleared" : "cleared",
  };
}

function stripPayeeName(row: LoadedRow): s.Transaction {
  const { payeeName: _ignored, ...rest } = row;
  return rest;
}

/** Payee IDs by name, adding a payee for each name the plan doesn't have yet. */
async function payeesFor(
  db: Db,
  planId: string,
  names: string[],
  now: number,
  changes: RowChange[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(names)];
  const ids = new Map<string, string>();
  for (const part of chunks(wanted)) {
    const found = await db
      .select({ id: s.payees.id, name: s.payees.name })
      .from(s.payees)
      .where(and(eq(s.payees.planId, planId), inArray(s.payees.name, part)));
    for (const p of found) ids.set(p.name, p.id);
  }
  for (const name of wanted) {
    if (ids.has(name)) continue;
    const payee = { id: ulid(now), planId, name, ynabId: null, ...stamp(now) };
    changes.push(created("payees", payee));
    ids.set(name, payee.id);
  }
  return ids;
}

function leftOutOf(actions: readonly PageAction[], loaded: Map<string, LoadedRow>): ApplyResult["leftOut"] {
  return actions.flatMap((a) => {
    const same = a.kind === "skip" && a.sameAs ? loaded.get(a.sameAs) : undefined;
    return a.kind === "skip" && same
      ? [{ providerTxnId: a.txn.providerTxnId, date: same.date, payee: same.payeeName ?? same.payeeRaw }]
      : [];
  });
}

function tally(actions: readonly PageAction[], vanishedPending: string[]): Omit<ApplyResult, "activityId" | "leftOut"> {
  const count = (kind: PageAction["kind"]) => actions.filter((a) => a.kind === kind).length;
  return {
    inserted: count("insert"),
    posted: count("post_pending"),
    matched: count("match"),
    modified: count("modify"),
    removed: count("remove"),
    unmatched: count("unmatch"),
    flagged: count("flag"),
    skipped: count("skip"),
    duplicates: actions.filter((a) => a.kind === "skip" && a.reason === "duplicate").length,
    beforeStart: actions.filter((a) => a.kind === "skip" && a.reason === "before_start").length,
    ignored: count("ignore"),
    vanishedPending,
  };
}

/** One line for the activity list: "TD: 3 new transactions, 1 matched, 1 removed". */
export function summaryOf(institution: string, r: Omit<ApplyResult, "activityId" | "leftOut">): string {
  const parts = [
    r.inserted > 0 ? plural(r.inserted, "new transaction", "new transactions") : null,
    r.posted > 0 ? `${r.posted} posted` : null,
    r.matched > 0 ? `${r.matched} matched` : null,
    r.modified > 0 ? `${r.modified} changed` : null,
    r.removed > 0 ? `${r.removed} removed` : null,
    r.unmatched + r.flagged > 0 ? `${r.unmatched + r.flagged} to check` : null,
  ].filter((p) => p !== null);
  return `${institution}: ${parts.length > 0 ? parts.join(", ") : "nothing new"}`;
}
