/**
 * What waits to be approved (product plan §5.2, D30), for one account or all of them: each transaction
 * with its suggested category, suggested transfer, and the one from YNAB it may be, and the pending transactions the bank removed
 * or changed the amount of.
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  HISTORY_DAYS,
  HISTORY_USES,
  needsCategory,
  type PairCandidate,
  suggestedCategories,
  usuallyShared,
  TRANSFER_PAIR_DAYS,
  transferPairs,
} from "../../domain/approvals";
import { MATCH_DAYS, sameTransactions } from "../../domain/bank/apply";
import { addDays } from "../../domain/dates";
import * as s from "../../db/schema";
import { lineShared, transferLines, withShared } from "./lists";
import { among, checked, waitsForApproval } from "../chunks";
import type { Db } from "../env";
import { together } from "../together";

/** The most transactions sent to approve at once; `total` says how many there are. */
export const APPROVALS_LIMIT = 200;
/** Transfers are suggested for transactions this recent, so the search for the other side stays small. */
export const PAIR_RECENT_DAYS = 60;
/** The most of each kind of note: transactions the bank removed, and those it changed. */
const NOTES_LIMIT = 50;

export async function approvals(db: Db, planId: string, options: { accountId?: string; today: string }) {
  const other = alias(s.transactions, "other");
  const conditions = [eq(s.transactions.planId, planId), waitsForApproval, isNull(s.transactions.deletedAt)];
  if (options.accountId) conditions.push(eq(s.transactions.accountId, options.accountId));

  const count = db
    .select({ total: sql<number>`count(*)` })
    .from(s.transactions)
    .where(and(...conditions));
  const waiting = db
    .select({
      id: s.transactions.id,
      accountId: s.transactions.accountId,
      date: s.transactions.date,
      amount: s.transactions.amount,
      payeeId: s.transactions.payeeId,
      payee: s.payees.name,
      payeeRaw: s.transactions.payeeRaw,
      memo: s.transactions.memo,
      status: s.transactions.status,
      cleared: s.transactions.cleared,
      needsReview: s.transactions.needsReview,
      source: s.transactions.source,
      fromBank: sql<number>`${s.transactions.connectionAccountId} is not null`,
      // Named, as a batch can't tell it from the transaction's own `account_id`.
      transferAccountId: sql<string | null>`${other.accountId}`.as("other_account_id"),
      transferTransactionId: s.transactions.transferTransactionId,
      transferLines: transferLines(other.id),
    })
    .from(s.transactions)
    .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
    .leftJoin(other, eq(other.id, s.transactions.transferTransactionId))
    .where(and(...conditions))
    .orderBy(desc(s.transactions.date), desc(s.transactions.id))
    .limit(APPROVALS_LIMIT);
  // Found again rather than by the IDs above, so their lines come in the same trip.
  const waitingIds = db
    .select({ id: s.transactions.id })
    .from(s.transactions)
    .where(and(...conditions))
    .orderBy(desc(s.transactions.date), desc(s.transactions.id))
    .limit(APPROVALS_LIMIT);

  const {
    count: [counted],
    rows,
    foundLines,
    accounts,
    vanished,
    changed,
  } = await together(db, {
    count,
    rows: waiting,
    foundLines: db
      .select({
        id: s.transactionLines.id,
        transactionId: s.transactionLines.transactionId,
        categoryId: s.transactionLines.categoryId,
        amount: s.transactionLines.amount,
        memo: s.transactionLines.memo,
        ...lineShared,
      })
      .from(s.transactionLines)
      .leftJoin(s.sharedItems, eq(s.sharedItems.lineId, s.transactionLines.id))
      .leftJoin(s.tabs, eq(s.tabs.id, s.sharedItems.tabId))
      .where(inArray(s.transactionLines.transactionId, waitingIds)),
    accounts: db
      .select({ id: s.accounts.id, onBudget: s.accounts.onBudget, closed: s.accounts.closed })
      .from(s.accounts)
      .where(eq(s.accounts.planId, planId)),
    vanished: vanishedRead(db, planId, options.accountId),
    changed: changedRead(db, planId, options.accountId),
  });
  const lines = Map.groupBy(foundLines.map(withShared), (l) => l.transactionId);
  const onBudget = new Map(accounts.map((a) => [a.id, a.onBudget]));

  const items = rows.map((r) => {
    const own = lines.get(r.id) ?? [];
    const needs = needsCategory({
      onBudget: onBudget.get(r.accountId) ?? true,
      otherOnBudget: r.transferAccountId ? (onBudget.get(r.transferAccountId) ?? true) : null,
      lines: own,
    });
    return { ...r, lines: own, needsCategory: needs };
  });

  // A suggested category for spending that still needs one, from the payee's history.
  const payeeIds = [
    ...new Set(items.filter((i) => i.needsCategory && i.payeeId && i.lines.length === 1).map((i) => i.payeeId!)),
  ];
  // The one already in the account that each new bank transaction may be, such as YNAB's under another name.
  const fromBank = items.filter(
    (i) => i.fromBank && (i.source === "bank" || i.source === "file") && !i.transferTransactionId,
  );

  // A suggested transfer for recent ones that aren't transfers or splits.
  const pairable = items.filter(
    (i) =>
      !i.transferTransactionId &&
      i.lines.length === 1 &&
      i.amount !== 0 &&
      i.date >= addDays(options.today, -PAIR_RECENT_DAYS),
  );
  const open = accounts.filter((a) => !a.closed).map((a) => a.id);

  // What could be shared and isn't.
  const sharable = new Map(
    items.flatMap((i) =>
      i.payeeId &&
      !i.transferTransactionId &&
      i.amount !== 0 &&
      (onBudget.get(i.accountId) ?? true) &&
      i.lines.every((l) => l.shared === null)
        ? [[i.id, i.payeeId] as const]
        : [],
    ),
  );

  const found = await together(db, {
    sharedHistory: sharedHistoryRead(
      db,
      planId,
      [...new Set(sharable.values())],
      addDays(options.today, -HISTORY_DAYS),
    ),
    history: payeeHistoryRead(db, planId, payeeIds, addDays(options.today, -HISTORY_DAYS)),
    same: sameRead(db, planId, fromBank),
    partners: partnersRead(db, planId, pairable, open),
  });
  const suggestions = suggestedCategories(found.history);
  const oftenShared = usuallyShared(found.sharedHistory);
  const same = possiblySame(fromBank, found.same);
  const partners = transferPartners(pairable, found.partners);

  return {
    total: counted?.total ?? 0,
    transactions: items.map(({ payeeId, fromBank: _fromBank, ...i }) => ({
      ...i,
      suggestedCategoryId:
        i.needsCategory && i.lines.length === 1 ? ((payeeId ? suggestions.get(payeeId) : undefined) ?? null) : null,
      /** Whether its payee's are usually shared, and this one isn't. */
      suggestedShared: oftenShared.has(sharable.get(i.id) ?? ""),
      suggestedSame: same.get(i.id) ?? null,
      suggestedTransfer: same.has(i.id) ? null : (partners.get(i.id) ?? null),
    })),
    vanished,
    changed,
  };
}

type Item = { id: string; accountId: string; date: string; amount: number };

/** The dates from `days` before the first of `items` to `days` after the last, as a condition. */
function datesAround(items: Item[], days: number) {
  const dates = items.map((i) => i.date).sort();
  return and(
    gte(s.transactions.date, addDays(dates[0]!, -days)),
    lte(s.transactions.date, addDays(dates.at(-1)!, days)),
  );
}

/** Whether a transaction's amount is one of these. */
const amountAmong = (amounts: number[]) =>
  sql`${s.transactions.amount} IN (SELECT value FROM json_each(${JSON.stringify([...new Set(amounts)])}))`;

/** Finds the transactions in the accounts of `items` that no bank has matched, with their amounts and around their dates. */
function sameRead(db: Db, planId: string, items: Item[]) {
  if (items.length === 0) return null;
  const other = alias(s.transactions, "other");
  const otherAccount = alias(s.accounts, "other_account");
  return db
    .select({
      id: s.transactions.id,
      accountId: s.transactions.accountId,
      date: s.transactions.date,
      amount: s.transactions.amount,
      payee: sql<
        string | null
      >`coalesce(${s.payees.name}, 'Transfer: ' || ${otherAccount.name}, ${s.transactions.payeeRaw})`,
    })
    .from(s.transactions)
    .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
    .leftJoin(other, eq(other.id, s.transactions.transferTransactionId))
    .leftJoin(otherAccount, eq(otherAccount.id, other.accountId))
    .where(
      and(
        among(s.transactions.accountId, [...new Set(items.map((i) => i.accountId))]),
        datesAround(items, MATCH_DAYS),
        amountAmong(items.map((i) => i.amount)),
        checked(s.transactions.planId, planId),
        isNull(s.transactions.deletedAt),
        isNull(s.transactions.connectionAccountId),
        inArray(s.transactions.source, ["ynab", "manual", "settlement"]),
      ),
    );
}

/** For each of `items`, the one of what `sameRead` found that it may be: in its account, with its amount and around its date. */
function possiblySame(items: Item[], rows: (Item & { payee: string | null })[]) {
  const found = new Map(rows.map((r) => [r.id, r]));
  return new Map(
    [...sameTransactions(items, rows)].map(([id, sameId]) => {
      const { date, payee } = found.get(sameId)!;
      return [id, { id: sameId, date, payee }];
    }),
  );
}

/**
 * How often each payee's latest approved transactions since `since` used each category, `HISTORY_USES` of them:
 * transactions with one line, not transfers, in categories that still exist and aren't hidden. Each payee's are
 * looked up newest first and no further back, so a shop with years of transactions costs no more than another.
 */
function payeeHistoryRead(db: Db, planId: string, payeeIds: string[], since: string) {
  if (payeeIds.length === 0) return null;
  return db
    .select({
      payeeId: sql<string>`${s.transactions.payeeId}`,
      categoryId: sql<string>`${s.transactionLines.categoryId}`,
      uses: sql<number>`count(*)`,
      lastDate: sql<string>`max(${s.transactions.date})`,
    })
    .from(s.transactions)
    .innerJoin(s.transactionLines, eq(s.transactionLines.transactionId, s.transactions.id))
    .where(
      sql`${s.transactions.id} in (
        select latest.id from json_each(${JSON.stringify(payeeIds)}) payee
        cross join transactions latest on latest.id in (
          select t.id from transactions t
          cross join transaction_lines tl on tl.transaction_id = t.id
          cross join categories c on c.id = tl.category_id
          where t.payee_id = payee.value and t.deleted_at is null and t.date >= ${since}
            and +t.plan_id = ${planId} and t.needs_review = 0 and t.transfer_transaction_id is null
            and c.deleted_at is null and c.hidden = 0
            and (select count(*) from transaction_lines l where l.transaction_id = t.id) = 1
          order by t.date desc, t.id desc limit ${HISTORY_USES}
        )
      )`,
    )
    .groupBy(s.transactions.payeeId, s.transactionLines.categoryId);
}

/**
 * How many of each payee's latest approved transactions since `since` were shared, of `HISTORY_USES` at most.
 * Transfers and tracking accounts, which can't be shared, are left out. Finds nothing for a plan that doesn't share.
 */
function sharedHistoryRead(db: Db, planId: string, payeeIds: string[], since: string) {
  if (payeeIds.length === 0) return null;
  return db
    .select({
      payeeId: sql<string>`${s.transactions.payeeId}`,
      uses: sql<number>`count(*)`,
      shared: sql<number>`sum(exists (
        select 1 from transaction_lines l join shared_items i on i.line_id = l.id where l.transaction_id = transactions.id
      ))`,
    })
    .from(s.transactions)
    .where(
      sql`exists (select 1 from sharing_pairs where plan_a_id = ${planId} or plan_b_id = ${planId})
        and ${s.transactions.id} in (
        select latest.id from json_each(${JSON.stringify(payeeIds)}) payee
        cross join transactions latest on latest.id in (
          select t.id from transactions t
          cross join accounts a on a.id = t.account_id
          where t.payee_id = payee.value and t.deleted_at is null and t.date >= ${since}
            and +t.plan_id = ${planId} and t.needs_review = 0 and t.transfer_transaction_id is null
            and a.on_budget = 1
          order by t.date desc, t.id desc limit ${HISTORY_USES}
        )
      )`,
    )
    .groupBy(s.transactions.payeeId);
}

interface PartnerOf {
  id: string;
  accountId: string;
  date: string;
  amount: number;
  waiting: boolean;
}

/** Finds the transactions in open accounts that could be the other side of a transfer: around the dates of `items`, with an opposite amount. */
function partnersRead(db: Db, planId: string, items: Item[], openAccountIds: string[]) {
  if (items.length === 0 || openAccountIds.length === 0) return null;
  return db
    .select({
      id: s.transactions.id,
      accountId: s.transactions.accountId,
      date: s.transactions.date,
      amount: s.transactions.amount,
      toApprove: s.transactions.needsReview,
    })
    .from(s.transactions)
    .where(
      and(
        among(s.transactions.accountId, openAccountIds),
        datesAround(items, TRANSFER_PAIR_DAYS),
        amountAmong(items.map((i) => -i.amount)),
        checked(s.transactions.planId, planId),
        isNull(s.transactions.deletedAt),
        isNull(s.transactions.transferTransactionId),
        // A settlement's own transaction can't become a transfer.
        ne(s.transactions.source, "settlement"),
        sql`(select count(*) from transaction_lines l where l.transaction_id = ${s.transactions.id}) = 1`,
      ),
    );
}

/** For each of `items`, the transaction in another open account that looks like the other side of a transfer, if any. */
function transferPartners(items: Item[], found: PairCandidate[]): Map<string, PartnerOf> {
  const candidates = new Map<string, PairCandidate>();
  for (const i of items) candidates.set(i.id, { ...i, toApprove: true });
  for (const c of found) if (!candidates.has(c.id)) candidates.set(c.id, c);

  const pairs = transferPairs([...candidates.values()]);
  const result = new Map<string, PartnerOf>();
  for (const item of items) {
    const partner = candidates.get(pairs.get(item.id) ?? "");
    if (partner)
      result.set(item.id, {
        id: partner.id,
        accountId: partner.accountId,
        date: partner.date,
        amount: partner.amount,
        waiting: partner.toApprove,
      });
  }
  return result;
}

/** Pending transactions the bank removed, newest first, until someone dismisses the note (product plan §4.6). */
function vanishedRead(db: Db, planId: string, accountId: string | undefined) {
  const conditions = [eq(s.transactions.planId, planId), isNotNull(s.transactions.vanishedAt)];
  if (accountId) conditions.push(eq(s.transactions.accountId, accountId));
  return db
    .select({
      id: s.transactions.id,
      accountId: s.transactions.accountId,
      date: s.transactions.date,
      amount: s.transactions.amount,
      payee: sql<string | null>`coalesce(${s.payees.name}, ${s.transactions.payeeRaw})`,
      vanishedAt: sql<number>`${s.transactions.vanishedAt}`,
    })
    .from(s.transactions)
    .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
    .where(and(...conditions))
    .orderBy(desc(s.transactions.vanishedAt), desc(s.transactions.id))
    .limit(NOTES_LIMIT);
}

/** Approved pending transactions whose amount the bank changed by a lot, newest first, until someone dismisses the note (product plan §4.6). */
function changedRead(db: Db, planId: string, accountId: string | undefined) {
  const conditions = [
    eq(s.transactions.planId, planId),
    isNotNull(s.transactions.approvedAmount),
    isNull(s.transactions.deletedAt),
  ];
  if (accountId) conditions.push(eq(s.transactions.accountId, accountId));
  return (
    db
      .select({
        id: s.transactions.id,
        accountId: s.transactions.accountId,
        date: s.transactions.date,
        amount: s.transactions.amount,
        approvedAmount: sql<number>`${s.transactions.approvedAmount}`,
        payee: sql<string | null>`coalesce(${s.payees.name}, ${s.transactions.payeeRaw})`,
      })
      .from(s.transactions)
      .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
      .where(and(...conditions))
      // The plus keeps SQLite from reading the whole plan in date order, instead of the few in the index of these.
      .orderBy(desc(sql`+${s.transactions.date}`), desc(s.transactions.id))
      .limit(NOTES_LIMIT)
  );
}
