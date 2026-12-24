/**
 * What changed (product plan §5.7): a month's spending in each category against its usual, which is the
 * median of the months before it. Unlike an average, one odd month hardly moves a median.
 */
import type { Month } from "../../domain/months";

/** How many months before the one shown say what's usual. */
export const USUAL_MONTHS = 6;
/** With fewer, there's no telling what's usual. */
export const FEWEST_MONTHS = 3;
/** How many changes show before the smaller ones are folded into one line. */
const MOST_SHOWN = 8;

export interface SpentRow {
  month: Month;
  categoryId: string;
  amount: number;
  purchases: number;
  settled: number;
}

export interface Change {
  categoryId: string;
  now: number;
  usual: number;
  /** `now` less `usual`. */
  change: number;
  purchases: number;
  usualPurchases: number;
  /** The part of `now` that's settling up: negative when that brought money in. */
  settled: number;
  /** Each month's spending, the earliest first and the one shown last. */
  history: number[];
}

export interface Changes {
  /** The ones that stand out, largest first. */
  standOut: Change[];
  /** The rest that changed at all, largest first. */
  smaller: Change[];
  /** Spent this month in categories with nothing in most months, such as a yearly bill: they have no usual to go by. */
  irregular: Change[];
  /** What `standOut` and `smaller` add up to. */
  total: number;
  settled: number;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

/** `months` are the ones before `month`, the earliest first. A month without a row is one with nothing spent. */
export function whatChanged(rows: readonly SpentRow[], months: readonly Month[], month: Month): Changes {
  const byCategory = new Map<string, Map<Month, SpentRow>>();
  for (const row of rows) {
    const of = byCategory.get(row.categoryId) ?? new Map<Month, SpentRow>();
    of.set(row.month, row);
    byCategory.set(row.categoryId, of);
  }
  const all = [...byCategory].map(([categoryId, of]): Change => {
    const before = months.map((m) => of.get(m)?.amount ?? 0);
    const now = of.get(month)?.amount ?? 0;
    const usual = median(before);
    return {
      categoryId,
      now,
      usual,
      change: now - usual,
      purchases: of.get(month)?.purchases ?? 0,
      usualPurchases: median(months.map((m) => of.get(m)?.purchases ?? 0)),
      settled: of.get(month)?.settled ?? 0,
      history: [...before, now],
    };
  });
  const largestFirst = (a: Change, b: Change) => Math.abs(b.change) - Math.abs(a.change) || (a.categoryId < b.categoryId ? -1 : 1);
  const regular = all.filter((c) => c.usual !== 0 && c.change !== 0).sort(largestFirst);
  const usualTotal = all.reduce((t, c) => t + Math.abs(c.usual), 0);
  // A tenth of its own usual, and a hundredth of everything's, so neither a steady large bill nor a small category's few dollars stands out.
  const standOut = regular.filter((c) => Math.abs(c.change) * 10 >= Math.abs(c.usual) && Math.abs(c.change) * 100 >= usualTotal).slice(0, MOST_SHOWN);
  const shown = new Set(standOut);
  return {
    standOut,
    smaller: regular.filter((c) => !shown.has(c)),
    irregular: all.filter((c) => c.usual === 0 && c.now !== 0).sort(largestFirst),
    total: regular.reduce((t, c) => t + c.change, 0),
    settled: all.reduce((t, c) => t + c.settled, 0),
  };
}

/** The one or two changes behind most of a total, going the same way as it. */
export function mainCauses({ standOut, total }: Pick<Changes, "standOut" | "total">): Change[] {
  const same = standOut.filter((c) => Math.sign(c.change) === Math.sign(total));
  const sum = same.reduce((t, c) => t + Math.abs(c.change), 0);
  const [first, second] = same;
  if (!first) return [];
  return !second || Math.abs(first.change) * 2 > sum ? [first] : [first, second];
}

/** How a category's purchases compare with usual: "7 purchases, usually 4." */
export function purchasesText({ purchases, usualPurchases }: Pick<Change, "purchases" | "usualPurchases">): string {
  const now = purchases === 0 ? "No purchases" : `${purchases} ${purchases === 1 ? "purchase" : "purchases"}`;
  return purchases === usualPurchases ? `${now}, as usual.` : `${now}, usually ${usualPurchases}.`;
}
