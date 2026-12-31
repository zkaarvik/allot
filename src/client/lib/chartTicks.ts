/** Which amounts and months a report's chart names along its sides, and how tall its stacks are. */
import type { Month } from "../../domain/months";

/** The most gaps between amounts. Any more, and steps of 250 would reach 1,250, which an axis rounds to "$1.3K". */
const MAX_GAPS = 4;

/**
 * Round amounts for the side of a chart, evenly spaced from at or below `low` to at or above `high`, and always with
 * zero. `unit` is how many of the amounts make one dollar (or yen), the smallest step. With nothing to show, only zero.
 */
export function amountTicks(low: number, high: number, unit: number): number[] {
  const bottom = Math.min(0, low);
  const top = Math.max(0, high);
  if (bottom === top) return [0];
  for (let size = unit; ; size *= 10) {
    // Steps of $2.50 would need their cents, so 2.5 is only for the larger sizes.
    for (const step of size === unit ? [size, size * 2, size * 5] : [size, size * 2, size * 2.5, size * 5]) {
      const first = Math.floor(bottom / step);
      const last = Math.ceil(top / step);
      if (last - first <= MAX_GAPS) return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step + 0);
    }
  }
}

/**
 * What to draw of each value in a stack, so that it ends at the values' total. A category with more refunds than
 * spending has nothing to draw, and its refunds come off the top of the others. When refunds are the larger part, the
 * stack goes below zero, and the spending comes off them in the same way.
 */
export function stackToTotal(values: number[]): number[] {
  const side = Math.sign(values.reduce((sum, value) => sum + value, 0));
  const drawn = values.map((value) => (Math.sign(value) === side ? value : 0));
  let excess = values.reduce((sum, value) => sum + (Math.sign(value) === -side ? Math.abs(value) : 0), 0);
  for (let i = drawn.length - 1; i >= 0 && excess > 0; i--) {
    const taken = Math.min(excess, Math.abs(drawn[i]!));
    drawn[i]! -= side * taken;
    excess -= taken;
  }
  return drawn;
}

/** Every month, or steps that come around to the same months each year, then whole years. */
const MONTH_STEPS = [1, 2, 3, 6, 12, 24, 60, 120];

/**
 * The months to name under a chart `width` wide, where each name needs `nameWidth`: as many as fit with the same step
 * between them, counted from January. `months` are in a row, with none missing.
 */
export function monthTicks(months: Month[], width: number, nameWidth: number): Month[] {
  const each = width / months.length;
  const step = MONTH_STEPS.find((s) => s * each >= nameWidth) ?? MONTH_STEPS.at(-1)!;
  return months.filter((m) => (Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1) % step === 0);
}
