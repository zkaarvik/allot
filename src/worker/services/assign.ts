/** Assigning money to categories, and moving it between them (product plan §4.2, §4.3). */
import { and, eq, isNull } from "drizzle-orm";
import { type Cents, cents, formatMoney, negate } from "../../domain/money";
import { assignLimitText, canAssign } from "../../domain/assignLimit";
import { isMonth, type Month, monthLabel, monthOf } from "../../domain/months";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { together } from "../together";
import { created, deleted, type RowChange, updated } from "./changes";
import { invalid } from "./errors";
import { categoryNotFound, categoryRead, stamp } from "./lookups";
import { runWrite, type WriteContext, type WriteScope } from "./write";

function requireMonth(month: Month) {
  if (!isMonth(month)) throw invalid("month_invalid", `A month must look like 2026-12, not "${month}".`);
}

/** The category found, if money can be assigned to it. */
function assignable(category: s.Category | undefined) {
  if (!category) throw categoryNotFound();
  if (category.role === "income")
    throw invalid("income_category", "Income goes to Waiting for a job, so money can't be assigned to it.");
  return category;
}

/** What's assigned to a category in a month. Not run yet, so it can be read together with other things. */
const assignmentRead = (db: Db, planId: string, month: Month, categoryId: string) =>
  db
    .select()
    .from(s.assignments)
    .where(
      and(eq(s.assignments.planId, planId), eq(s.assignments.month, month), eq(s.assignments.categoryId, categoryId)),
    );

/**
 * The change that sets a category's assigned amount in a month ($0 removes the row), given the row it has now.
 * Refused past the limit on how far ahead money can be assigned.
 */
function assignedChange(
  before: typeof s.assignments.$inferSelect | undefined,
  wanted: { planId: string; month: Month; categoryId: string; amount: number },
  { now, today }: Pick<WriteScope, "now" | "today">,
): { change: RowChange | null; previous: number } {
  const { amount } = wanted;
  const previous = before?.amount ?? 0;
  if (amount === previous) return { change: null, previous };
  const thisMonth = monthOf(today);
  if (!canAssign(wanted.month, thisMonth, previous, amount)) throw invalid("month_too_far", assignLimitText(thisMonth));
  if (!before) return { change: created("assignments", { ...wanted, ...stamp(now) }), previous };
  if (amount === 0) return { change: deleted("assignments", before), previous };
  return { change: updated("assignments", before, { ...before, amount, updatedAt: now }), previous };
}

/** Sets how much is assigned to a category in a month. */
export function assign(ctx: WriteContext, input: { categoryId: string; month: Month; amount: Cents }) {
  return runWrite(ctx, async ({ db, plan, now, today }) => {
    requireMonth(input.month);
    const { found, before } = await together(db, {
      found: categoryRead(db, plan.id, input.categoryId),
      before: assignmentRead(db, plan.id, input.month, input.categoryId),
    });
    const category = assignable(found[0]);
    const { change } = assignedChange(
      before[0],
      { planId: plan.id, month: input.month, categoryId: category.id, amount: input.amount },
      { now, today },
    );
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
  return runWrite(ctx, async ({ db, plan, now, today }) => {
    requireMonth(input.month);
    if (input.amount <= 0)
      throw invalid("amount_positive", `Move an amount above ${formatMoney(cents(0), plan.currency)}.`);
    if (input.fromCategoryId === input.toCategoryId) throw invalid("same_category", "Choose two different categories.");
    const { fromFound, toFound, fromAssigned, toAssigned } = await together(db, {
      fromFound: categoryRead(db, plan.id, input.fromCategoryId),
      toFound: categoryRead(db, plan.id, input.toCategoryId),
      fromAssigned: assignmentRead(db, plan.id, input.month, input.fromCategoryId),
      toAssigned: assignmentRead(db, plan.id, input.month, input.toCategoryId),
    });
    const from = assignable(fromFound[0]);
    const to = assignable(toFound[0]);
    const changed = (category: s.Category, before: typeof s.assignments.$inferSelect | undefined, by: number) =>
      assignedChange(
        before,
        { planId: plan.id, month: input.month, categoryId: category.id, amount: (before?.amount ?? 0) + by },
        { now, today },
      ).change;
    const changes = [
      changed(from, fromAssigned[0], negate(input.amount)),
      changed(to, toAssigned[0], input.amount),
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
  return runWrite(ctx, async ({ db, plan, now, today }) => {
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
      const category = assignable(categories.get(categoryId));
      const { change, previous } = assignedChange(
        assigned.get(category.id),
        { planId: plan.id, month: input.month, categoryId: category.id, amount },
        { now, today },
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
