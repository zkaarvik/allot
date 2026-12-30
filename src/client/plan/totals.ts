/** A group's or the whole plan's month, added up for the plan's column totals. */
import { type Cents, cents } from "../../domain/money";
import type { Month } from "../../domain/months";
import type { MonthCategory, MonthView } from "../lib/plan";

export interface Totals {
  assigned: Cents;
  /** Spending, so above zero when money went out. */
  spent: Cents;
  available: Cents;
}

export function categoryTotals(categories: Pick<MonthCategory, "assigned" | "activity" | "available">[]): Totals {
  const sum = (of: (c: (typeof categories)[number]) => number) =>
    cents(categories.reduce((total, c) => total + of(c), 0));
  return {
    assigned: sum((c) => c.assigned),
    spent: cents(0 - sum((c) => c.activity)),
    available: sum((c) => c.available),
  };
}

/**
 * Every category, hidden ones too, with the spending that still needs a category: each column's whole month.
 * "Needs a category" shows no Available, so it isn't in that total either.
 */
export function planTotals(
  view: { groups: { categories: Parameters<typeof categoryTotals>[0] }[] } & Pick<MonthView, "uncategorised">,
): Totals {
  const all = categoryTotals(view.groups.flatMap((g) => g.categories));
  return {
    assigned: all.assigned,
    spent: cents(all.spent - view.uncategorised),
    available: all.available,
  };
}

/**
 * Last month's overspending that lowered Waiting for a job, or null when there's nothing to say. The figure is
 * today's whichever month is open, so only this month explains it: a later one's hasn't been taken yet.
 */
export function overspendingTaken(view: Pick<MonthView, "month" | "overspentIn">, thisMonth: Month): Cents | null {
  return view.month === thisMonth && view.overspentIn > 0 ? cents(view.overspentIn) : null;
}
