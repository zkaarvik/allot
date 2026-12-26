/** How much room the plan's Assigned and Available columns need, so every row's are as wide as the longest amounts. */
import { type Cents, type CurrencyCode, formatMoney } from "../../domain/money";
import type { MonthCategory } from "../lib/plan";

/**
 * An amount's width in ems, from its characters: tabular figures are all as wide as each other. Measured in Figtree;
 * a symbol that isn't here counts as a wide one.
 */
export function amountEms(amount: Cents, currency: CurrencyCode): number {
  let ems = 0;
  for (const c of formatMoney(amount, currency))
    ems += /[\d−]/.test(c) ? 0.62 : /[.,\s]/.test(c) ? 0.23 : c === "$" ? 0.56 : 0.92;
  return ems;
}

/** The widest amount in each column. Both are 0 for a plan without rows, which leaves the columns at their least. */
export function columnEms(
  rows: Pick<MonthCategory, "assigned" | "available">[],
  currency: CurrencyCode,
): { assigned: number; available: number } {
  const widest = (amounts: Cents[]) => Math.max(0, ...amounts.map((a) => amountEms(a, currency)));
  return { assigned: widest(rows.map((r) => r.assigned)), available: widest(rows.map((r) => r.available)) };
}
