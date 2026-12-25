/**
 * What waits to be approved (product plan §5.2, D30), for one account or all of them: each transaction
 * with its suggested category, suggested transfer, and the one from YNAB it may be, and the pending transactions the bank removed.
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  HISTORY_DAYS,
  HISTORY_USES,
  needsCategory,
  type PairCandidate,
  type PayeeHistory,
  suggestedCategories,
  TRANSFER_PAIR_DAYS,
  transferPairs,
} from "../../domain/approvals";
import { MATCH_DAYS, sameTransactions } from "../../domain/bank/apply";
import { addDays } from "../../domain/dates";
import { ruleFor } from "../../domain/payeeRules";
import * as s from "../../db/schema";
import { lineShared, withShared } from "./lists";
import { chunks, waitsForApproval } from "../chunks";
import type { Db } from "../env";
import { planRules } from "../services/rules";

/** The most transactions sent to approve at once; `total` says how many there are. */
export const APPROVALS_LIMIT = 200;
/** Transfers are suggested for transactions this recent, so the search for the other side stays small. */
export const PAIR_RECENT_DAYS = 60;
const VANISHED_LIMIT = 50;

export async function approvals(db: Db, planId: string, options: { accountId?: string; today: string }) {
  const other = alias(s.transactions, "other");
  const conditions = [eq(s.transactions.planId, planId), waitsForApproval, isNull(s.transactions.deletedAt)];
  if (options.accountId) conditions.push(eq(s.transactions.accountId, options.accountId));

  const [count] = await db
    .select({ total: sql<number>`count(*)` })
    .from(s.transactions)
    .where(and(...conditions));
  const rows = await db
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
      transferAccountId: other.accountId,
      transferTransactionId: s.transactions.transferTransactionId,
      transferCategoryId: sql<
        string | null
      >`(select category_id from transaction_lines where transaction_id = ${other.id} limit 1)`,
    })
    .from(s.transactions)
    .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
    .leftJoin(other, eq(other.id, s.transactions.transferTransactionId))
    .where(and(...conditions))
    .orderBy(desc(s.transactions.date), desc(s.transactions.id))
    .limit(APPROVALS_LIMIT);

  const lines = await linesOf(
    db,
    rows.map((r) => r.id),
  );
  const accounts = await db
    .select({ id: s.accounts.id, onBudget: s.accounts.onBudget, closed: s.accounts.closed })
    .from(s.accounts)
    .where(eq(s.accounts.planId, planId));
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

  // The rule for each one, if any: its category comes before history's (product plan §5.4).
  const rules = await planRules(db, planId);
  const ruleOf = new Map(items.map((i) => [i.id, ruleFor(rules, { description: i.payeeRaw, name: i.payee })]));

  // A suggested category for spending that still needs one, from the payee's history.
  const payeeIds = [
    ...new Set(items.filter((i) => i.needsCategory && i.payeeId && i.lines.length === 1).map((i) => i.payeeId!)),
  ];
  const suggestions = suggestedCategories(
    await payeeHistory(db, planId, payeeIds, addDays(options.today, -HISTORY_DAYS)),
  );

  // The one already in the account that each new bank transaction may be, such as YNAB's under another name.
  const same = await possiblySame(
    db,
    planId,
    items.filter((i) => i.fromBank && (i.source === "bank" || i.source === "file") && !i.transferTransactionId),
  );

  // A suggested transfer for recent ones that aren't transfers or splits.
  const pairable = items.filter(
    (i) =>
      !i.transferTransactionId &&
      i.lines.length === 1 &&
      i.amount !== 0 &&
      i.date >= addDays(options.today, -PAIR_RECENT_DAYS),
  );
  const partners = await transferPartners(
    db,
    planId,
    pairable,
    accounts.filter((a) => !a.closed).map((a) => a.id),
  );

  return {
    total: count?.total ?? 0,
    transactions: items.map(({ payeeId, fromBank: _fromBank, ...i }) => ({
      ...i,
      ruleId: ruleOf.get(i.id)?.id ?? null,
      suggestedCategoryId:
        i.needsCategory && i.lines.length === 1
          ? (ruleOf.get(i.id)?.categoryId ?? (payeeId ? suggestions.get(payeeId) : undefined) ?? null)
          : null,
      suggestedSame: same.get(i.id) ?? null,
      suggestedTransfer: same.has(i.id) ? null : (partners.get(i.id) ?? null),
    })),
    vanished: await vanished(db, planId, options.accountId),
  };
}

interface SameAs {
  id: string;
  date: string;
  payee: string | null;
}

/** For each of `items`, a transaction in its account that no bank has matched, with the same amount and around the same date. */
async function possiblySame(
  db: Db,
  planId: string,
  items: { id: string; accountId: string; date: string; amount: number }[],
): Promise<Map<string, SameAs>> {
  if (items.length === 0) return new Map();
  const dates = items.map((i) => i.date).sort();
  const from = addDays(dates[0]!, -MATCH_DAYS);
  const to = addDays(dates.at(-1)!, MATCH_DAYS);
  const found = new Map<string, SameAs & { accountId: string; amount: number }>();
  const other = alias(s.transactions, "other");
  const otherAccount = alias(s.accounts, "other_account");
  for (const accountId of new Set(items.map((i) => i.accountId))) {
    for (const amounts of chunks([...new Set(items.filter((i) => i.accountId === accountId).map((i) => i.amount))])) {
      const rows = await db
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
            eq(s.transactions.accountId, accountId),
            gte(s.transactions.date, from),
            lte(s.transactions.date, to),
            inArray(s.transactions.amount, amounts),
            eq(s.transactions.planId, planId),
            isNull(s.transactions.deletedAt),
            isNull(s.transactions.connectionAccountId),
            inArray(s.transactions.source, ["ynab", "manual", "settlement"]),
          ),
        );
      for (const r of rows) found.set(r.id, r);
    }
  }
  return new Map(
    [...sameTransactions(items, [...found.values()])].map(([id, sameId]) => {
      const { date, payee } = found.get(sameId)!;
      return [id, { id: sameId, date, payee }];
    }),
  );
}

async function linesOf(db: Db, transactionIds: string[]) {
  const byTransaction = new Map<
    string,
    ReturnType<
      typeof withShared<
        {
          id: string;
          transactionId: string;
          categoryId: string | null;
          amount: number;
          memo: string | null;
        } & Parameters<typeof withShared>[0]
      >
    >[]
  >();
  for (const part of chunks(transactionIds)) {
    const found = await db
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
      .where(inArray(s.transactionLines.transactionId, part));
    for (const line of found)
      byTransaction.set(line.transactionId, [...(byTransaction.get(line.transactionId) ?? []), withShared(line)]);
  }
  return byTransaction;
}

/**
 * How often each payee's latest approved transactions since `since` used each category, `HISTORY_USES` of them:
 * transactions with one line, not transfers, in categories that still exist and aren't hidden. Each payee's are
 * looked up newest first and no further back, so a shop with years of transactions costs no more than another.
 */
async function payeeHistory(db: Db, planId: string, payeeIds: string[], since: string): Promise<PayeeHistory[]> {
  if (payeeIds.length === 0) return [];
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

interface PartnerOf {
  id: string;
  accountId: string;
  date: string;
  amount: number;
  waiting: boolean;
}

/**
 * For each of `items`, the transaction in another open account that looks like the other side of a
 * transfer, if any: from that account's transactions around the same dates with the opposite amount.
 */
async function transferPartners(
  db: Db,
  planId: string,
  items: { id: string; accountId: string; date: string; amount: number }[],
  openAccountIds: string[],
): Promise<Map<string, PartnerOf>> {
  if (items.length === 0 || openAccountIds.length === 0) return new Map();
  const dates = items.map((i) => i.date).sort();
  const from = addDays(dates[0]!, -TRANSFER_PAIR_DAYS);
  const to = addDays(dates.at(-1)!, TRANSFER_PAIR_DAYS);
  const amounts = [...new Set(items.map((i) => -i.amount))];

  const candidates = new Map<string, PairCandidate>();
  for (const i of items) candidates.set(i.id, { ...i, toApprove: true });
  for (const accountPart of chunks(openAccountIds)) {
    // Account IDs and amounts share one statement's bound values, so amounts go in smaller lists.
    for (let a = 0; a < amounts.length; a += Math.max(1, 90 - accountPart.length)) {
      const amountPart = amounts.slice(a, a + Math.max(1, 90 - accountPart.length));
      const found = await db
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
            inArray(s.transactions.accountId, accountPart),
            gte(s.transactions.date, from),
            lte(s.transactions.date, to),
            inArray(s.transactions.amount, amountPart),
            eq(s.transactions.planId, planId),
            isNull(s.transactions.deletedAt),
            isNull(s.transactions.transferTransactionId),
            sql`(select count(*) from transaction_lines l where l.transaction_id = ${s.transactions.id}) = 1`,
          ),
        );
      for (const c of found) if (!candidates.has(c.id)) candidates.set(c.id, c);
    }
  }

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
async function vanished(db: Db, planId: string, accountId: string | undefined) {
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
    .limit(VANISHED_LIMIT);
}
