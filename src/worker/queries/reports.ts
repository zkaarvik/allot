/**
 * Reports (product plan §5.7, technical design §13). Each returns small aggregated rows (by month and
 * category, payee or account) that the client turns into charts, tables and CSV.
 *
 * - **Spending** is every line in a spending category, as a positive cost (refunds take it down),
 *   settlement lines included, so a settled tab already shows each plan's true share. Spending still needing a
 *   category counts under `NEEDS_CATEGORY`, so a month adds up to the plan's Spent. Money in counts nowhere until
 *   it has a category, and a transfer between budget accounts has none.
 * - **My share only** takes off the other plan's part of shared items this plan paid that aren't
 *   settled yet (settled ones are already evened out by the settlement lines).
 * - **Income** is every line in an income category, except starting balances (`notStartingBalance`). An
 *   adjustment made while reconciling counts, below zero too, as it does in the plan.
 * - **Net worth** is each account's balance at the end of each month, worked back from its stored balance.
 */
import { and, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, notInArray, or, sql } from "drizzle-orm";
import { addDays } from "../../domain/dates";
import { FULL_BPS } from "../../domain/settlement";
import { addMonths, monthOf, monthRange } from "../../domain/months";
import { NEEDS_CATEGORY } from "../../domain/registerSearch";
import { STARTING_BALANCE } from "../../domain/words";
import { alias } from "drizzle-orm/sqlite-core";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { together } from "../together";

export interface ReportFilter {
  /** Dates, inclusive: 2026-01-01 to 2026-12-31. */
  from: string;
  to: string;
  /** Only these accounts; all when left out. */
  accountIds?: string[] | undefined;
  /** Only this far into each month, such as "24": December 1 to 24 and November 1 to 24. */
  throughDay?: string | undefined;
}

/**
 * Leaves out starting balances: the adjustment saved at the same moment as its account, and YNAB's, which only
 * have the payee's name to go by. Later adjustments are from reconciling. Needs the transaction and payee joined.
 */
const notStartingBalance = and(
  sql`not (${s.transactions.source} = 'adjustment' and ${s.transactions.createdAt} = (select opened.created_at from accounts opened where opened.id = ${s.transactions.accountId}))`,
  or(isNull(s.payees.name), sql`lower(${s.payees.name}) <> ${STARTING_BALANCE.toLowerCase()}`),
);

/**
 * Up to this many months, a report reads only the lines of its months (`lines_plan_month`). Over a longer range,
 * SQLite's own choice of index reads fewer rows.
 */
const BY_MONTH_UP_TO = 60;

function lineFilters(planId: string, f: ReportFilter) {
  const first = monthOf(f.from);
  const last = monthOf(f.to);
  const byMonth = last < addMonths(first, BY_MONTH_UP_TO);
  return and(
    eq(s.transactionLines.planId, planId),
    isNull(s.transactions.deletedAt),
    gte(s.transactions.date, f.from),
    lte(s.transactions.date, f.to),
    f.throughDay ? sql`substr(${s.transactions.date}, 9, 2) <= ${f.throughDay}` : undefined,
    // A line's month is its transaction's, so these change nothing but how many rows are read.
    ...(byMonth ? [gte(s.transactionLines.month, first), lte(s.transactionLines.month, last)] : []),
    f.accountIds && f.accountIds.length > 0 ? inArray(s.transactions.accountId, f.accountIds) : undefined,
  );
}

/**
 * Spending that needs a category, as the plan's Spent counts it. Money in isn't spending until a category says it's
 * a refund. Needs the line's transaction and account joined.
 */
export const uncategorizedSpending = and(
  isNull(s.transactionLines.categoryId),
  // Only a transfer with no category looks up its other side: one between budget accounts needs none.
  or(
    isNull(s.transactions.transferTransactionId),
    sql`not exists (select 1 from transactions o cross join accounts oa on oa.id = o.account_id where o.id = ${s.transactions.transferTransactionId} and oa.on_budget = 1)`,
  ),
  eq(s.accounts.onBudget, true),
  lt(s.transactionLines.amount, 0),
);

/** Integer division rounding half away from zero, as the settlement math does. */
function share(amount: number, bps: number): number {
  const q = Math.floor((Math.abs(amount) * 2 * bps + FULL_BPS) / (2 * FULL_BPS));
  return amount < 0 ? -q : q;
}

interface SpendingFilter extends ReportFilter {
  /** My share only. */
  mine?: boolean | undefined;
  /** Only this category (`NEEDS_CATEGORY` for what has none yet), reading only its lines. */
  categoryId?: string | undefined;
}

/** Spending by month and category: `amount` positive for money spent. */
export async function spendingRows(db: Db, planId: string, f: SpendingFilter) {
  return (await spendingDetails(db, planId, f)).map(({ month, categoryId, amount }) => ({ month, categoryId, amount }));
}

/**
 * Spending by month and category, each month only as far in as the range's last day is in its own, so a
 * month that isn't over goes with the same days of the ones before it. A month's last day takes whole months.
 * Money moved to savings isn't in `amount`: it's `saved`, negative when more came back.
 */
export async function sameDaysRows(db: Db, planId: string, f: SpendingFilter) {
  const wholeMonths = monthOf(addDays(f.to, 1)) !== monthOf(f.to);
  const rows = await spendingDetails(db, planId, { ...f, throughDay: wholeMonths ? undefined : f.to.slice(8) });
  return rows.map((r) => ({ ...r, amount: r.amount - r.saved }));
}

/** What's owed on tracking accounts. Paying it is spending, while the other ones hold savings. */
const DEBT_KINDS: s.AccountKind[] = ["credit_card", "line_of_credit", "mortgage", "loan", "other_liability"];

const otherSide = alias(s.transactions, "other_side");
const otherAccount = alias(s.accounts, "other_account");
const toSavings = sql`(${otherAccount.onBudget} = 0 and ${notInArray(otherAccount.kind, DEBT_KINDS)})`;

/**
 * With each amount, how many purchases it's from, and how much of it is settling up or moving money to
 * tracking accounts that aren't debts: negative when that brought money in.
 */
async function spendingDetails(db: Db, planId: string, f: SpendingFilter) {
  const one = f.categoryId !== undefined && f.categoryId !== NEEDS_CATEGORY ? f.categoryId : undefined;
  const inCategory = one === undefined ? undefined : eq(s.transactionLines.categoryId, one);
  // Each column has a name of its own: a batch's rows lose the ones that share one.
  const categorized = db
    .select({
      month: s.transactionLines.month,
      categoryId: s.transactionLines.categoryId,
      amount: sql<number>`-sum(${s.transactionLines.amount})`.as("spent_amount"),
      purchases:
        sql<number>`sum(${s.transactionLines.amount} < 0 and ${s.transactions.source} <> 'settlement' and not coalesce(${toSavings}, 0))`.as(
          "spent_purchases",
        ),
      settled:
        sql<number>`-sum(case when ${s.transactions.source} = 'settlement' then ${s.transactionLines.amount} else 0 end)`.as(
          "spent_settled",
        ),
      saved: sql<number>`-sum(case when ${toSavings} then ${s.transactionLines.amount} else 0 end)`.as("spent_saved"),
    })
    .from(s.transactionLines)
    .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
    .innerJoin(s.categories, eq(s.categories.id, s.transactionLines.categoryId))
    // Only a transfer has these, so they read little.
    .leftJoin(otherSide, eq(otherSide.id, s.transactions.transferTransactionId))
    .leftJoin(otherAccount, eq(otherAccount.id, otherSide.accountId))
    .where(and(lineFilters(planId, f), inCategory, eq(s.categories.role, "spending")))
    .groupBy(s.transactionLines.month, s.transactionLines.categoryId);
  // Asked for apart, so the index by category finds them. None is a settlement.
  const uncategorized = db
    .select({
      month: s.transactionLines.month,
      categoryId: sql<string>`${NEEDS_CATEGORY}`.as("needs_category"),
      amount: sql<number>`-sum(${s.transactionLines.amount})`.as("spent_amount"),
      purchases: sql<number>`sum(${s.transactionLines.amount} < 0 and not coalesce(${toSavings}, 0))`.as(
        "spent_purchases",
      ),
      settled: sql<number>`0`.as("spent_settled"),
      saved: sql<number>`-sum(case when ${toSavings} then ${s.transactionLines.amount} else 0 end)`.as("spent_saved"),
    })
    .from(s.transactionLines)
    .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
    .innerJoin(s.accounts, eq(s.accounts.id, s.transactions.accountId))
    .leftJoin(otherSide, eq(otherSide.id, s.transactions.transferTransactionId))
    .leftJoin(otherAccount, eq(otherAccount.id, otherSide.accountId))
    .where(and(lineFilters(planId, f), uncategorizedSpending))
    .groupBy(s.transactionLines.month);
  const rows =
    f.categoryId === undefined
      ? (await db.batch([categorized, uncategorized])).flat()
      : await (one === undefined ? uncategorized : categorized);
  const result = rows.map((r) => ({
    month: r.month,
    categoryId: r.categoryId!,
    amount: Number(r.amount),
    purchases: Number(r.purchases),
    settled: Number(r.settled) || 0,
    saved: Number(r.saved) || 0,
  }));
  if (!f.mine) return result;

  // The other plan's part of what this plan paid for both, until it's settled.
  const shared = await db
    .select({
      month: s.transactionLines.month,
      categoryId: s.transactionLines.categoryId,
      sharedAmount: s.sharedItems.sharedAmount,
      payerShareBps: s.sharedItems.payerShareBps,
    })
    .from(s.sharedItems)
    .innerJoin(s.transactionLines, eq(s.transactionLines.id, s.sharedItems.lineId))
    .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
    .innerJoin(s.accounts, eq(s.accounts.id, s.transactions.accountId))
    .leftJoin(s.categories, eq(s.categories.id, s.transactionLines.categoryId))
    .leftJoin(s.tabs, eq(s.tabs.id, s.sharedItems.tabId))
    .where(
      and(
        lineFilters(planId, f),
        eq(s.sharedItems.payerPlanId, planId),
        inCategory,
        f.categoryId === NEEDS_CATEGORY
          ? uncategorizedSpending
          : or(eq(s.categories.role, "spending"), uncategorizedSpending),
        or(isNull(s.sharedItems.tabId), ne(s.tabs.status, "closed")),
      ),
    );
  const byKey = new Map(result.map((r) => [`${r.month}|${r.categoryId}`, r]));
  for (const item of shared) {
    const theirs = share(item.sharedAmount, FULL_BPS - item.payerShareBps);
    if (theirs === 0) continue;
    const categoryId = item.categoryId ?? NEEDS_CATEGORY;
    const key = `${item.month}|${categoryId}`;
    const row = byKey.get(key) ?? {
      month: item.month,
      categoryId,
      amount: 0,
      purchases: 0,
      settled: 0,
      saved: 0,
    };
    row.amount -= theirs;
    if (!byKey.has(key)) {
      byKey.set(key, row);
      result.push(row);
    }
  }
  return result;
}

/** Income by month and payee: `amount` positive for money in. Starting balances aren't income. */
export async function incomeRows(db: Db, planId: string, f: ReportFilter) {
  const rows = await db
    .select({
      month: s.transactionLines.month,
      payeeId: s.transactions.payeeId,
      payee: s.payees.name,
      amount: sql<number>`sum(${s.transactionLines.amount})`,
    })
    // SQLite keeps the order of cross joins: the income categories, then only their lines
    // (`lines_plan_category_month`). Left to choose, it reads the lines of every category.
    .from(s.categories)
    .crossJoin(s.transactionLines)
    .crossJoin(s.transactions)
    .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
    .where(
      and(
        eq(s.categories.planId, planId),
        eq(s.categories.role, "income"),
        eq(s.transactionLines.categoryId, s.categories.id),
        eq(s.transactions.id, s.transactionLines.transactionId),
        lineFilters(planId, f),
        notStartingBalance,
      ),
    )
    .groupBy(s.transactionLines.month, s.transactions.payeeId);
  return rows.map((r) => ({
    month: r.month,
    payeeId: r.payeeId,
    payee: r.payee ?? "No payee",
    amount: Number(r.amount),
  }));
}

/**
 * Each account's balance at the end of each month from `from`'s month to `to`'s, or at `to` in the last one.
 * It works back from the stored balances, taking off each month's transactions, so only those since the
 * range began are read. Accounts with nothing yet are left out of a month.
 */
export async function netWorthRows(db: Db, planId: string, f: ReportFilter) {
  const some = f.accountIds && f.accountIds.length > 0 ? f.accountIds : null;
  const first = monthOf(f.from);
  // One batch, so the balances and the transactions are as of the same moment.
  const [accounts, changes] = await db.batch([
    db
      .select({
        id: s.accounts.id,
        balance: sql<number>`coalesce(${s.accountTotals.balance}, 0)`.as("stored_balance"),
        firstDate: sql<
          string | null
        >`(select t.date from transactions t where t.account_id = ${s.accounts.id} and t.deleted_at is null order by t.date limit 1)`.as(
          "first_date",
        ),
      })
      .from(s.accounts)
      .leftJoin(s.accountTotals, eq(s.accountTotals.accountId, s.accounts.id))
      .where(and(eq(s.accounts.planId, planId), some ? inArray(s.accounts.id, some) : undefined))
      .orderBy(s.accounts.id),
    db
      .select({
        accountId: s.transactions.accountId,
        // Null for what comes after the range.
        month: sql<
          string | null
        >`case when ${s.transactions.date} <= ${f.to} then substr(${s.transactions.date}, 1, 7) end`.as("change_month"),
        amount: sql<number>`sum(${s.transactions.amount})`.as("change_amount"),
      })
      .from(s.transactions)
      .where(
        and(
          eq(s.transactions.planId, planId),
          isNull(s.transactions.deletedAt),
          gte(s.transactions.date, `${first}-01`),
          some ? inArray(s.transactions.accountId, some) : undefined,
        ),
      )
      .groupBy(s.transactions.accountId, sql`change_month`),
  ]);
  const changed = new Map(changes.map((c) => [`${c.accountId}|${c.month ?? "after"}`, Number(c.amount)]));
  const running = new Map(accounts.map((a) => [a.id, Number(a.balance) - (changed.get(`${a.id}|after`) ?? 0)]));
  const out: { month: string; accountId: string; balance: number }[] = [];
  for (const month of monthRange(first, monthOf(f.to)).reverse()) {
    for (const { id, firstDate } of accounts) {
      const balance = running.get(id)!;
      if (firstDate !== null && firstDate <= f.to && monthOf(firstDate) <= month)
        out.push({ month, accountId: id, balance });
      running.set(id, balance - (changed.get(`${id}|${month}`) ?? 0));
    }
  }
  return out.reverse();
}

/** The plan's accounts and categories, for the filters and names, and the date of its first transaction. */
export async function reportLookups(db: Db, planId: string) {
  const { accounts, categories, groups, first } = await together(db, {
    accounts: db
      .select({
        id: s.accounts.id,
        name: s.accounts.name,
        kind: s.accounts.kind,
        onBudget: s.accounts.onBudget,
        closed: s.accounts.closed,
      })
      .from(s.accounts)
      .where(eq(s.accounts.planId, planId))
      .orderBy(s.accounts.sort, s.accounts.name),
    categories: db
      .select({
        id: s.categories.id,
        name: s.categories.name,
        groupId: s.categories.groupId,
        role: s.categories.role,
        deleted: isNotNull(s.categories.deletedAt).mapWith(Boolean).as("is_deleted"),
      })
      .from(s.categories)
      .where(eq(s.categories.planId, planId))
      .orderBy(s.categories.sort),
    groups: db
      .select({ id: s.categoryGroups.id, name: s.categoryGroups.name })
      .from(s.categoryGroups)
      .where(eq(s.categoryGroups.planId, planId))
      .orderBy(s.categoryGroups.sort),
    first: db
      .select({ date: sql<string | null>`min(${s.transactions.date})`.as("first_date") })
      .from(s.transactions)
      .where(and(eq(s.transactions.planId, planId), isNull(s.transactions.deletedAt))),
  });
  return { accounts, categories, groups, firstDate: first[0]?.date ?? null };
}

export const LINES_LIMIT = 500;

/**
 * The lines behind a bar: one category's spending (`NEEDS_CATEGORY` for what has none yet), or one payee's
 * income, in the range. Newest first.
 * `only` keeps what What changed counts as spending, or as savings.
 */
export async function reportLines(
  db: Db,
  planId: string,
  f: ReportFilter & {
    categoryId?: string | undefined;
    payeeId?: string | null | undefined;
    only?: "spending" | "savings" | undefined;
  },
) {
  const rows = await db
    .select({
      lineId: s.transactionLines.id,
      transactionId: s.transactions.id,
      date: s.transactions.date,
      accountId: s.transactions.accountId,
      account: s.accounts.name,
      payee: s.payees.name,
      /** The other account of a transfer, which often has no payee. */
      transferAccount: otherAccount.name,
      memo: sql<string | null>`coalesce(${s.transactionLines.memo}, ${s.transactions.memo})`,
      categoryId: s.transactionLines.categoryId,
      amount: s.transactionLines.amount,
    })
    .from(s.transactionLines)
    .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
    .innerJoin(s.accounts, eq(s.accounts.id, s.transactions.accountId))
    .leftJoin(s.categories, eq(s.categories.id, s.transactionLines.categoryId))
    .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
    .leftJoin(otherSide, eq(otherSide.id, s.transactions.transferTransactionId))
    .leftJoin(otherAccount, eq(otherAccount.id, otherSide.accountId))
    .where(
      and(
        lineFilters(planId, f),
        f.only === "savings" ? toSavings : f.only === "spending" ? sql`not coalesce(${toSavings}, 0)` : undefined,
        f.categoryId === NEEDS_CATEGORY
          ? uncategorizedSpending
          : f.categoryId
            ? eq(s.transactionLines.categoryId, f.categoryId)
            : isNotNull(s.transactionLines.categoryId),
        f.payeeId !== undefined
          ? and(
              eq(s.categories.role, "income"),
              notStartingBalance,
              f.payeeId === null ? isNull(s.transactions.payeeId) : eq(s.transactions.payeeId, f.payeeId),
            )
          : undefined,
      ),
    )
    .orderBy(sql`${s.transactions.date} desc`, sql`${s.transactionLines.id} desc`)
    .limit(LINES_LIMIT + 1);
  return { lines: rows.slice(0, LINES_LIMIT), more: rows.length > LINES_LIMIT };
}
