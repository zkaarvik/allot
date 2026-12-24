/** Assigning money to categories, and moving it between them (product plan §4.2, §4.3). */
import { and, eq, isNull } from "drizzle-orm";
import { type Cents, cents, formatMoney } from "../../domain/money";
import { isMonth, type Month, monthLabel } from "../../domain/months";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { created, deleted, type RowChange, updated } from "./changes";
import { invalid } from "./errors";
import { categoryInPlan, categoryNotFound, stamp } from "./lookups";
import { runWrite, type WriteContext } from "./write";

function requireMonth(month: Month) {
  if (!isMonth(month)) throw invalid("month_invalid", `A month must look like 2026-12, not "${month}".`);
}

function refuseIncome(category: s.Category) {
  if (category.role === "income")
    throw invalid("income_category", "Income goes to Waiting for a job, so money can't be assigned to it.");
  return category;
}

const assignable = async (db: Db, planId: string, categoryId: string) =>
  refuseIncome(await categoryInPlan(db, planId, categoryId));

/** The change that sets a category's assigned amount in a month to `amount` ($0 removes the row). */
async function setAssigned(
  db: Db,
  planId: string,
  categoryId: string,
  month: Month,
  amount: number,
  now: number,
): Promise<{ change: RowChange | null; previous: number }> {
  const before = await db.query.assignments.findFirst({
    where: and(
      eq(s.assignments.planId, planId),
      eq(s.assignments.month, month),
      eq(s.assignments.categoryId, categoryId),
    ),
  });
  return assignedChange(before, { planId, month, categoryId, amount }, now);
}

function assignedChange(
  before: typeof s.assignments.$inferSelect | undefined,
  wanted: { planId: string; month: Month; categoryId: string; amount: number },
  now: number,
): { change: RowChange | null; previous: number } {
  const { amount } = wanted;
  const previous = before?.amount ?? 0;
  if (amount === previous) return { change: null, previous };
  if (!before) return { change: created("assignments", { ...wanted, ...stamp(now) }), previous };
  if (amount === 0) return { change: deleted("assignments", before), previous };
  return { change: updated("assignments", before, { ...before, amount, updatedAt: now }), previous };
}

/** Sets how much is assigned to a category in a month. */
export function assign(ctx: WriteContext, input: { categoryId: string; month: Month; amount: Cents }) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    requireMonth(input.month);
    const category = await assignable(db, plan.id, input.categoryId);
    const { change } = await setAssigned(db, plan.id, category.id, input.month, input.amount, now);
    return {
      value: { assigned: input.amount },
      changes: change ? [change] : [],
      action: "assign",
      summary: `Assigned ${formatMoney(input.amount, plan.currency)} to ${category.name} for ${monthLabel(input.month)}`,
    };
  });
}

/**
 * Moves money from one category to another in a month, by changing both assigned amounts.
 * Covering overspending is a move into the overspent category (product plan §4.3).
 */
export function moveMoney(
  ctx: WriteContext,
  input: { fromCategoryId: string; toCategoryId: string; month: Month; amount: Cents },
) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    requireMonth(input.month);
    if (input.amount <= 0)
      throw invalid("amount_positive", `Move an amount above ${formatMoney(cents(0), plan.currency)}.`);
    if (input.fromCategoryId === input.toCategoryId) throw invalid("same_category", "Choose two different categories.");
    const from = await assignable(db, plan.id, input.fromCategoryId);
    const to = await assignable(db, plan.id, input.toCategoryId);
    const fromAssigned = await db.query.assignments.findFirst({
      where: and(
        eq(s.assignments.planId, plan.id),
        eq(s.assignments.month, input.month),
        eq(s.assignments.categoryId, from.id),
      ),
    });
    const toAssigned = await db.query.assignments.findFirst({
      where: and(
        eq(s.assignments.planId, plan.id),
        eq(s.assignments.month, input.month),
        eq(s.assignments.categoryId, to.id),
      ),
    });
    const changes = [
      (await setAssigned(db, plan.id, from.id, input.month, (fromAssigned?.amount ?? 0) - input.amount, now)).change,
      (await setAssigned(db, plan.id, to.id, input.month, (toAssigned?.amount ?? 0) + input.amount, now)).change,
    ].filter((c): c is RowChange => c !== null);
    return {
      value: { moved: cents(input.amount) },
      changes,
      action: "move",
      summary: `Moved ${formatMoney(input.amount, plan.currency)} from ${from.name} to ${to.name} in ${monthLabel(input.month)}`,
    };
  });
}

/** At most this many categories in one assign, within one write's batch. */
export const ASSIGN_MANY_LIMIT = 200;

/**
 * Sets several categories' assigned amounts for a month as one change, with one undo. Used by
 * "Assign all targets" (product plan §5.1).
 */
export function assignMany(
  ctx: WriteContext,
  input: { month: Month; amounts: { categoryId: string; amount: Cents }[]; reason?: "targets" },
) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    requireMonth(input.month);
    if (input.amounts.length > ASSIGN_MANY_LIMIT)
      throw invalid("too_many", `Assign to at most ${ASSIGN_MANY_LIMIT} categories at once.`);
    const changes: RowChange[] = [];
    const names: string[] = [];
    let total = 0;
    // Read together: a request can make only 50 queries on Cloudflare's free plan.
    const categories = new Map(
      (
        await db
          .select()
          .from(s.categories)
          .where(and(eq(s.categories.planId, plan.id), isNull(s.categories.deletedAt)))
      ).map((c) => [c.id, c]),
    );
    const assigned = new Map(
      (
        await db
          .select()
          .from(s.assignments)
          .where(and(eq(s.assignments.planId, plan.id), eq(s.assignments.month, input.month)))
      ).map((a) => [a.categoryId, a]),
    );
    for (const { categoryId, amount } of input.amounts) {
      const found = categories.get(categoryId);
      if (!found) throw categoryNotFound();
      const category = refuseIncome(found);
      const { change, previous } = assignedChange(
        assigned.get(category.id),
        { planId: plan.id, month: input.month, categoryId: category.id, amount },
        now,
      );
      if (change) {
        changes.push(change);
        names.push(category.name);
        total += amount - previous;
      }
    }
    // One category is named: "Assigned $100.00 to Groceries to reach its target".
    const only = names.length === 1 ? names[0] : null;
    const count = only ?? `${changes.length} categories`;
    const why = input.reason === "targets" ? (only ? " to reach its target" : " to reach their targets") : "";
    return {
      value: { changed: changes.length, total: cents(total) },
      changes,
      action: "assign.many",
      summary: `Assigned ${formatMoney(cents(total), plan.currency)} to ${count}${why} for ${monthLabel(input.month)}`,
    };
  });
}
