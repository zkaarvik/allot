/** How long an amount takes to count to its new value. The slots' fills take as long (`Slot`). */
export const COUNT_MS = 450;

/** The whole cents to show this long after an amount started to change: quick at first, then slowing to a stop. */
export function countedAt(from: number, to: number, elapsed: number): number {
  if (elapsed >= COUNT_MS) return to;
  const left = 1 - Math.max(0, elapsed) / COUNT_MS;
  return Math.round(from + (to - from) * (1 - left ** 3));
}
