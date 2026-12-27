/** How much room a table's amounts need, so a column is as wide in every row as its longest amount: the plan's and the register's. */
import { type Cents, cents, type CurrencyCode, formatMoney } from "../../domain/money";
import type { MonthCategory } from "./plan";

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

/** The widest amount in the register's rows, each with its plus or minus, and in their splits' lines. 0 without rows. */
export function registerEms(rows: { amount: number; lines: { amount: number }[] }[], currency: CurrencyCode): number {
  // A plus is as wide as a minus.
  const signed = (amount: number) => amountEms(cents(-Math.abs(amount)), currency);
  return rows.reduce((most, t) => Math.max(most, signed(t.amount), ...t.lines.map((l) => signed(l.amount))), 0);
}
