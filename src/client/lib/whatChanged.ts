/**
 * What changed (product plan §5.7): a month's spending in each category against its usual, which is the
 * median of the months before it. Unlike an average, one odd month hardly moves a median. It can go with
 * the same month last year instead.
 */
import { addMonths, type Month, monthRange } from "../../domain/months";

/** What a month is compared with. */
export type Comparison = "6-months" | "12-months" | "last-year";

export const COMPARISON_LABELS: Record<Comparison, string> = {
  "6-months": "vs last 6 months",
  "12-months": "vs last 12 months",
  "last-year": "vs last year",
};

/** With fewer, there's no telling what's usual. */
export const FEWEST_MONTHS = 3;
/**
 * The months a comparison goes by, and the ones a category's history shows: a year of them for a comparison
 * that reaches that far. Neither has a month from before the plan's first full one, which can't say what's
 * usual. `compared` is empty when there are too few.
 */
export function comparedMonths(
  comparison: Comparison,
  month: Month,
  firstDate: string | null,
): { compared: Month[]; shown: Month[] } {
  const full = (m: Month) => firstDate !== null && `${m}-01` >= firstDate;
  const shown = monthRange(addMonths(month, comparison === "6-months" ? -6 : -12), addMonths(month, -1)).filter(full);
  const compared =
    comparison === "last-year"
      ? shown.filter((m) => m === addMonths(month, -12))
      : shown.length >= FEWEST_MONTHS
        ? shown
        : [];
  return { compared, shown };
}

/** How many changes show before the smaller ones are folded into one line. */
const MOST_SHOWN = 8;

export interface SpentRow {
  month: Month;
  categoryId: string;
  amount: number;
  purchases: number;
  settled: number;
  /** Moved to savings, and not in `amount`: negative when more came back. */
  saved: number;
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
  /** What was moved to savings, or came back when it's negative, where that changed. It isn't spending, so nothing else counts it. */
  saved: Change[];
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

/**
 * `compared` are the months that say what's usual, and `shown` the ones in each history before `month`, the
 * earliest first. A month without a row is one with nothing spent. Against one month alone, nothing is
 * irregular: a category without spending in it changed by all that was spent.
 */
export function whatChanged(
  rows: readonly SpentRow[],
  { compared, shown }: { compared: readonly Month[]; shown: readonly Month[] },
  month: Month,
): Changes {
  const byCategory = new Map<string, Map<Month, SpentRow>>();
  for (const row of rows) {
    const of = byCategory.get(row.categoryId) ?? new Map<Month, SpentRow>();
    of.set(row.month, row);
    byCategory.set(row.categoryId, of);
  }
  const all = [...byCategory].map(([categoryId, of]): Change => {
    const spentIn = (m: Month) => of.get(m)?.amount ?? 0;
    const now = of.get(month)?.amount ?? 0;
    const usual = median(compared.map(spentIn));
    return {
      categoryId,
      now,
      usual,
      change: now - usual,
      purchases: of.get(month)?.purchases ?? 0,
      usualPurchases: median(compared.map((m) => of.get(m)?.purchases ?? 0)),
      settled: of.get(month)?.settled ?? 0,
      history: [...shown.map(spentIn), now],
    };
  });
  const savedIn = (of: Map<Month, SpentRow>, m: Month) => of.get(m)?.saved ?? 0;
  const saved = [...byCategory].map(([categoryId, of]): Change => {
    const now = savedIn(of, month);
    const usual = median(compared.map((m) => savedIn(of, m)));
    return {
      categoryId,
      now,
      usual,
      change: now - usual,
      purchases: 0,
      usualPurchases: 0,
      settled: 0,
      history: [...shown.map((m) => savedIn(of, m)), now],
    };
  });
  const largestFirst = (a: Change, b: Change) =>
    Math.abs(b.change) - Math.abs(a.change) || (a.categoryId < b.categoryId ? -1 : 1);
  const hasUsual = (c: Change) => c.usual !== 0 || compared.length === 1;
  const regular = all.filter((c) => hasUsual(c) && c.change !== 0).sort(largestFirst);
  const usualTotal = all.reduce((t, c) => t + Math.abs(c.usual), 0);
  // A tenth of its own usual, and a hundredth of everything's, so neither a steady large bill nor a small category's few dollars stands out.
  const standOut = regular
    .filter((c) => Math.abs(c.change) * 10 >= Math.abs(c.usual) && Math.abs(c.change) * 100 >= usualTotal)
    .slice(0, MOST_SHOWN);
  const standing = new Set(standOut);
  return {
    standOut,
    smaller: regular.filter((c) => !standing.has(c)),
    irregular: all.filter((c) => !hasUsual(c) && c.now !== 0).sort(largestFirst),
    saved: saved.filter((c) => c.change !== 0).sort(largestFirst),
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

/** How a category's purchases compare: "7 purchases, usually 4." or "7 purchases, 4 last year." */
export function purchasesText(
  { purchases, usualPurchases }: Pick<Change, "purchases" | "usualPurchases">,
  comparison: Comparison,
): string {
  const now = purchases === 0 ? "No purchases" : `${purchases} ${purchases === 1 ? "purchase" : "purchases"}`;
  if (comparison === "last-year")
    return purchases === usualPurchases ? `${now}, the same as last year.` : `${now}, ${usualPurchases} last year.`;
  return purchases === usualPurchases ? `${now}, as usual.` : `${now}, usually ${usualPurchases}.`;
}

/**
 * What a category's row doesn't say about its change: how many purchases there were, and money that came
 * in, such as a refund, which makes spending negative. `money` writes an amount.
 */
export function changeText(
  c: Pick<Change, "now" | "usual" | "purchases" | "usualPurchases">,
  comparison: Comparison,
  money: (amount: number) => string,
): string {
  const cameIn = (amount: number, purchases: number) =>
    `${money(-amount)} ${purchases > 0 ? "more came in than was spent" : "came in"}.`;
  const parts: string[] = [];
  if (c.purchases > 0 || c.usualPurchases > 0) parts.push(purchasesText(c, comparison));
  else if (c.now === 0) parts.push("Nothing spent.");
  if (c.now < 0) parts.push(cameIn(c.now, c.purchases));
  if (c.usual < 0)
    parts.push(`${comparison === "last-year" ? "Last year" : "Usually"}, ${cameIn(c.usual, c.usualPurchases)}`);
  return parts.join(" ");
}

/** A row of savings: "Nothing saved, $5,000.00 withdrawn last year" or "$500.00 saved, usually $400.00 saved". */
export function savedText(
  { now, usual }: Pick<Change, "now" | "usual">,
  comparison: Comparison,
  money: (amount: number) => string,
): string {
  const moved = (amount: number) =>
    amount === 0 ? "nothing" : `${money(Math.abs(amount))} ${amount > 0 ? "saved" : "withdrawn"}`;
  return `${now === 0 ? "Nothing saved" : moved(now)}, ${comparison === "last-year" ? `${moved(usual)} last year` : `usually ${moved(usual)}`}`;
}
