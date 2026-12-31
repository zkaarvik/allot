/** Quick-assign amounts and monthly targets (product plan §5.1), worked out from the month view. */
import { type Cents, cents } from "../../domain/money";
import type { MonthCategory } from "../lib/plan";

export interface QuickAssign {
  id: "last-assigned" | "last-spent" | "average-spent" | "target" | "zero";
  label: string;
  amount: Cents;
}

/** What the average is called, by how many months it covers: a new plan has fewer than three. */
export const averageLabel = (months: number) => `${months}-month average`;

/** What a category's assigned amount could be set to. The details show which one it is already. */
export function quickAssignOptions(category: MonthCategory): QuickAssign[] {
  const options: QuickAssign[] = [
    { id: "last-assigned", label: "Assigned last month", amount: cents(category.lastAssigned) },
  ];
  if (category.lastSpent !== null)
    options.push({ id: "last-spent", label: "Spent last month", amount: cents(category.lastSpent) });
  if (category.averageSpent) {
    const { months, amount } = category.averageSpent;
    options.push({ id: "average-spent", label: averageLabel(months), amount: cents(amount) });
  }
  if (category.monthlyTarget !== null)
    options.push({ id: "target", label: "Monthly target", amount: cents(category.monthlyTarget) });
  // Enough to bring Available to $0.00: more for an overspent category, less for one with money left.
  const toZero = category.assigned - category.available;
  if (category.available !== 0 && toZero >= 0) {
    options.push({ id: "zero", label: "Bring Available to zero", amount: cents(toZero) });
  }
  return options;
}

/** How much less than its target a category is assigned: nothing without a target, even when Assigned is below zero. */
export const underTarget = ({ monthlyTarget, assigned }: Pick<MonthCategory, "monthlyTarget" | "assigned">): Cents =>
  cents(monthlyTarget === null ? 0 : Math.max(0, monthlyTarget - assigned));

/** The categories assigned less than their target, with the amount that reaches it, and the total more needed. */
export function targetShortfall(categories: MonthCategory[]) {
  const below = categories.filter((c) => underTarget(c) > 0);
  return {
    amounts: below.map((c) => ({ categoryId: c.id, amount: cents(c.monthlyTarget as number) })),
    total: cents(below.reduce((sum, c) => sum + underTarget(c), 0)),
    count: below.length,
  };
}

/**
 * What reaches every target, or null when there's nothing to reach or too little waiting for all of them: assigning
 * more than there is would undo what the other actions ask for.
 */
export function reachableTargets(categories: MonthCategory[], waiting: Cents) {
  const shortfall = targetShortfall(categories);
  return shortfall.count > 0 && waiting >= shortfall.total ? shortfall : null;
}
