/**
 * The plan grid for one month (technical design §8): every category's numbers, and the plan's totals.
 * A month after the last stored one is worked out in memory from the stored month before it, so the
 * plan can be opened for any future month without writing anything.
 */
import { and, asc, count, eq, inArray, isNull, lte, max, min, ne, or, sum } from "drizzle-orm";
import {
  type CategoryMonth,
  type EngineAccount,
  type EngineCategory,
  fundedShare,
  recalculateFrom,
  waitingForAJob,
} from "../../domain/budget";
import { cents } from "../../domain/money";
import { addMonths, type Month } from "../../domain/months";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { owedByCategory, planMappings, unsettledItems } from "./owed";
import { uncategorizedSpending } from "./reports";

type Numbers = Pick<CategoryMonth, "assigned" | "activity" | "available" | "overspent">;
const ZERO: Numbers = { assigned: cents(0), activity: cents(0), available: cents(0), overspent: cents(0) };

type PlanFigures = {
  income: number;
  uncategorised: number;
  uncategorisedAvailable: number;
  uncategorisedCount: number;
  assigned: number;
  overspentIn: number;
  fundsToDate: number;
};
const NOTHING: PlanFigures = {
  income: 0,
  uncategorised: 0,
  uncategorisedAvailable: 0,
  uncategorisedCount: 0,
  assigned: 0,
  overspentIn: 0,
  fundsToDate: 0,
};

/** The newest month up to `month` that has stored totals: `month` itself, unless it's after the last one. */
const storedMonth = (db: Db, planId: string, month: Month) =>
  db
    .select({ month: max(s.planMonths.month) })
    .from(s.planMonths)
    .where(and(eq(s.planMonths.planId, planId), lte(s.planMonths.month, month)));

/** The stored rows a month's figures come from, as queries for a batch: its categories, and the plan's. */
const storedFigures = (db: Db, planId: string, month: Month) =>
  [
    db
      .select()
      .from(s.categoryMonths)
      .where(and(eq(s.categoryMonths.planId, planId), eq(s.categoryMonths.month, storedMonth(db, planId, month)))),
    db
      .select()
      .from(s.planMonths)
      .where(and(eq(s.planMonths.planId, planId), eq(s.planMonths.month, storedMonth(db, planId, month)))),
  ] as const;

/**
 * One month's category rows and plan totals: stored, or for a month after the last stored one, worked out
 * in memory from it. A month before the first stored one has none.
 */
function monthFigures(
  month: Month,
  storedRows: (typeof s.categoryMonths.$inferSelect)[],
  storedPlan: typeof s.planMonths.$inferSelect | undefined,
  accounts: EngineAccount[],
  categories: EngineCategory[],
): { rows: Map<string, Numbers>; plan: PlanFigures } {
  if (!storedPlan) return { rows: new Map(), plan: NOTHING };
  if (storedPlan.month === month)
    return { rows: new Map(storedRows.map((r) => [r.categoryId, r as unknown as Numbers])), plan: storedPlan };
  // A later month: nothing is stored yet, so carry the last stored month forward.
  const state = recalculateFrom(
    { accounts, categories, lines: [], assignments: [] },
    addMonths(storedPlan.month, 1),
    month,
    {
      categoryMonths: storedRows.map((r) => ({ categoryId: r.categoryId, available: cents(r.available) })),
      planMonth: {
        fundsToDate: cents(storedPlan.fundsToDate),
        uncategorisedAvailable: cents(storedPlan.uncategorisedAvailable),
      },
    },
  );
  return {
    rows: new Map(state.categoryMonths.filter((r) => r.month === month).map((r) => [r.categoryId, r])),
    plan: state.planMonths.find((p) => p.month === month) ?? NOTHING,
  };
}

/**
 * `thisMonth` is today's month. "Waiting for a job" is the plan's figure today, whichever month is open,
 * as YNAB shows Ready to Assign: money in to date, less everything ever assigned (D31). A past month's own
 * figure was usually income given jobs the month after, so showing it would only alarm.
 *
 * Every read goes in one batch: one trip to the database, all as of the same moment. A batch's rows come
 * back by column name, so a query in it can't select two columns with the same name.
 */
export async function monthView(db: Db, planId: string, month: Month, thisMonth: Month) {
  const lastMonth = addMonths(month, -1);
  // The average ends at this month when planning further ahead, as the months between haven't happened yet.
  const averageEnd = lastMonth < thisMonth ? lastMonth : thisMonth;
  const latest = [averageEnd, addMonths(averageEnd, -1), addMonths(averageEnd, -2)];
  const [
    groups,
    allCategories,
    accounts,
    storedRows,
    [storedPlan],
    todayRows,
    [todayPlan],
    history,
    [note],
    [ever],
    [uncategorized],
    unsettled,
    mappings,
  ] = await db.batch([
    db
      .select()
      .from(s.categoryGroups)
      // Income isn't assigned, so its group isn't part of the grid.
      .where(
        and(
          eq(s.categoryGroups.planId, planId),
          isNull(s.categoryGroups.deletedAt),
          or(isNull(s.categoryGroups.system), ne(s.categoryGroups.system, "income")),
        ),
      )
      .orderBy(asc(s.categoryGroups.sort), asc(s.categoryGroups.name)),
    db
      .select()
      .from(s.categories)
      .where(eq(s.categories.planId, planId))
      .orderBy(asc(s.categories.sort), asc(s.categories.name)),
    db
      .select({ id: s.accounts.id, onBudget: s.accounts.onBudget })
      .from(s.accounts)
      .where(eq(s.accounts.planId, planId)),
    ...storedFigures(db, planId, month),
    ...storedFigures(db, planId, thisMonth),
    db
      .select({
        month: s.categoryMonths.month,
        categoryId: s.categoryMonths.categoryId,
        assigned: s.categoryMonths.assigned,
        activity: s.categoryMonths.activity,
      })
      .from(s.categoryMonths)
      .where(and(eq(s.categoryMonths.planId, planId), inArray(s.categoryMonths.month, [lastMonth, ...latest]))),
    db
      .select({ notes: s.monthNotes.notes })
      .from(s.monthNotes)
      .where(and(eq(s.monthNotes.planId, planId), eq(s.monthNotes.month, month))),
    // From the months' stored totals, a row a month. Everything ever assigned: every month with an assignment is
    // stored, in the same batch as the assignment. And every transaction that still needs a category, in any month:
    // the reminder under the banner (D19).
    db
      .select({
        assigned: sum(s.planMonths.assigned),
        uncategorised: sum(s.planMonths.uncategorised).as("uncategorised_ever"),
        needCategory: sum(s.planMonths.uncategorisedCount),
        months: count(),
        first: min(s.planMonths.month),
      })
      .from(s.planMonths)
      .where(eq(s.planMonths.planId, planId)),
    // The stored total has money in taken off it, so the month's spending is added up from its lines.
    db
      .select({ spending: sum(s.transactionLines.amount) })
      .from(s.transactionLines)
      .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
      .innerJoin(s.accounts, eq(s.accounts.id, s.transactions.accountId))
      .where(
        and(
          eq(s.transactionLines.planId, planId),
          eq(s.transactionLines.month, month),
          isNull(s.transactions.deletedAt),
          uncategorizedSpending,
        ),
      ),
    unsettledItems(db, planId),
    planMappings(db, planId),
  ]);
  const categories = allCategories.filter((c) => c.deletedAt === null && c.role !== "income");
  const { rows, plan } = monthFigures(month, storedRows, storedPlan, accounts, allCategories);
  const today = monthFigures(thisMonth, todayRows, todayPlan, accounts, allCategories).plan;

  // Quick-assign (product plan §5.1): last month's assigned and spent, and the average spent over the latest
  // three. Months before the plan's first aren't counted, or a new plan's average would be too low.
  const averaged = latest.filter((m) => ever?.first != null && m >= ever.first);
  const quick = (categoryId: string) => {
    const rows = history.filter((h) => h.categoryId === categoryId);
    const last = rows.find((h) => h.month === lastMonth);
    // Spending is negative activity; a month of refunds counts as $0.00 spent.
    const spent = (h: { activity: number } | undefined) => Math.max(0, -(h?.activity ?? 0));
    return {
      lastAssigned: cents(last?.assigned ?? 0),
      /** Null when the month before hasn't happened yet. */
      lastSpent: lastMonth > thisMonth ? null : cents(spent(last)),
      /** Null with fewer than two months to average. */
      averageSpent:
        averaged.length < 2
          ? null
          : {
              months: averaged.length,
              amount: cents(
                Math.round(
                  averaged.reduce((total, m) => total + spent(rows.find((h) => h.month === m)), 0) / averaged.length,
                ),
              ),
            },
    };
  };

  // What's owed is as of today and settling pays it into this month, so only this month shows it.
  const { owed, unplaced } = owedByCategory(
    planId,
    month === thisMonth ? unsettled : [],
    mappings,
    new Set(categories.map((c) => c.id)),
  );

  return {
    month,
    waiting: waitingForAJob({ fundsToDate: cents(today.fundsToDate) }, cents(Number(ever?.assigned ?? 0))),
    /** Nothing has happened in the plan, in any month: no transactions, and nothing assigned. */
    empty: (ever?.months ?? 0) === 0,
    income: plan.income,
    assigned: plan.assigned,
    /**
     * "Needs a category" (D19): this month's spending, zero or below, and what's left in it (negative when
     * overspent). Money in counts only in what's left, which gives it a row but isn't shown as an amount: until it
     * has a category, it may be pay or a refund.
     */
    uncategorised: Number(uncategorized?.spending ?? 0),
    uncategorisedAvailable: plan.uncategorisedAvailable,
    /** Last month's overspending, taken from this month's Waiting for a job. */
    overspentIn: plan.overspentIn,
    /**
     * Transactions in any month that still need a category, and their total. The total is money in less money out, so
     * it isn't an amount to show.
     */
    needCategory: { count: Number(ever?.needCategory ?? 0), total: cents(Number(ever?.uncategorised ?? 0)) },
    /** What's owed for shared categories no category in the plan is chosen for, and for items without one (null). */
    owedUnplaced: unplaced,
    notes: note?.notes ?? "",
    groups: groups.map((g) => ({
      id: g.id,
      name: g.name,
      system: g.system,
      hidden: g.hidden,
      categories: categories
        .filter((c) => c.groupId === g.id)
        .map((c) => {
          const n = rows.get(c.id) ?? ZERO;
          return {
            id: c.id,
            name: c.name,
            role: c.role,
            hidden: c.hidden,
            monthlyTarget: c.monthlyTarget,
            assigned: n.assigned,
            activity: n.activity,
            available: n.available,
            overspent: n.overspent,
            funded: fundedShare(n),
            /** What settling up would bring to the category (positive), or take from it (negative), for shared spending that isn't settled. */
            owed: owed.get(c.id) ?? cents(0),
            ...quick(c.id),
          };
        }),
    })),
  };
}
