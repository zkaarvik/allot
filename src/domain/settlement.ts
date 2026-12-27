/**
 * Settle-up math (product plan §6.4, technical design §11), adapted from Evenly's, which has settled
 * our real tabs. Pure: no I/O. The client uses it for the preview and the Worker for the real write.
 *
 * Sharing is between two plans, A and B (a sharing pair's `plan_a_id` and `plan_b_id`). For each
 * shared category c, A's balance is what B owes A in c:
 *   balanceA(c) = Σ(items A paid in c × B's share) − Σ(items B paid in c × A's share)
 * and B's is its negation. The net is the sum over categories.
 *
 * Amounts are in the plan currency's minor unit (`Cents`), the same for both plans in a pair.
 * Rounding: balances are kept exact (cents × 10 000, so basis-point shares never lose precision). The
 * net is rounded once to a whole cent, half away from zero; then category lines are rounded by largest
 * remainder so they add up to exactly that net. B's lines are the exact negation of A's.
 */
import { cents, type Cents, negate } from "./money";

/** A whole share in basis points: 5000 is half. */
export const FULL_BPS = 10_000;

export type Side = "A" | "B";

export interface SettlementItem {
  payer: Side;
  /** The shared category it's counted in. */
  categoryId: string;
  /** The shared amount, positive for a cost and negative for a refund. */
  sharedAmount: Cents;
  /** The payer's own share in basis points (5000 is 50/50, 0 is "the other owes all of it"). */
  payerShareBps: number;
}

export interface CategoryBalance {
  categoryId: string;
  /** What A and B paid in this category. */
  paidA: Cents;
  paidB: Cents;
  /** What B owes A in this category, rounded so the lines add up to `netA`. */
  balanceA: Cents;
}

export interface SettlementResult {
  totalShared: Cents;
  paidA: Cents;
  paidB: Cents;
  /** Categories with any item, in the order first seen. */
  categories: CategoryBalance[];
  /** What B owes A overall (negative when A owes B). */
  netA: Cents;
  /** Who pays whom, or null when all square. */
  transfer: { from: Side; to: Side; amount: Cents } | null;
}

export function validateShareBps(bps: number): boolean {
  return Number.isInteger(bps) && bps >= 0 && bps <= FULL_BPS;
}

/** A typed percentage in basis points; null when it isn't one from 0 to 100 with at most two decimals. */
export function parseShareBps(text: string): number | null {
  const typed = text.trim().replace(/\s*%$/, "");
  return /^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(typed) && Number(typed) <= 100 ? Math.round(Number(typed) * 100) : null;
}

/** The pair's usual split: one plan's share in basis points (no plan set: 50/50). */
export interface UsualSplit {
  usualSplitPlanId: string | null;
  usualSplitBps: number;
}

/** A plan's own share under the usual split, which is the `payerShareBps` an item it paid starts with. */
export function usualShareOf(u: UsualSplit, planId: string): number {
  if (u.usualSplitPlanId === null) return FULL_BPS / 2;
  return u.usualSplitPlanId === planId ? u.usualSplitBps : FULL_BPS - u.usualSplitBps;
}

/** Integer division by d > 0, rounding half away from zero (never −0). */
function divRoundHalfAway(n: number, d: number): number {
  const q = Math.floor((Math.abs(n) * 2 + d) / (2 * d));
  return n < 0 && q !== 0 ? -q : q;
}

export function computeSettlement(items: readonly SettlementItem[]): SettlementResult {
  const scale = FULL_BPS; // exact balances are in cents × FULL_BPS
  const byCategory = new Map<string, { paidA: number; paidB: number; exact: number }>();
  let paidA = 0;
  let paidB = 0;

  for (const item of items) {
    if (!validateShareBps(item.payerShareBps)) throw new RangeError(`Invalid share: ${item.payerShareBps}`);
    if (!Number.isSafeInteger(item.sharedAmount)) throw new RangeError(`Invalid amount: ${item.sharedAmount}`);
    const c = byCategory.get(item.categoryId) ?? { paidA: 0, paidB: 0, exact: 0 };
    // What the other plan owes the payer, exactly, in cents × FULL_BPS.
    const owedExact = item.sharedAmount * (FULL_BPS - item.payerShareBps);
    if (item.payer === "A") {
      c.paidA += item.sharedAmount;
      c.exact += owedExact;
      paidA += item.sharedAmount;
    } else {
      c.paidB += item.sharedAmount;
      c.exact -= owedExact;
      paidB += item.sharedAmount;
    }
    byCategory.set(item.categoryId, c);
  }

  const entries = [...byCategory.entries()];
  const net = divRoundHalfAway(
    entries.reduce((sum, [, c]) => sum + c.exact, 0),
    scale,
  );

  // Largest remainder: floor every line, then give the cents left over to the lines with the largest
  // remainders (ties broken by category id, so the result never depends on order). With F the sum of
  // floors and R the sum of remainders over scale, the leftover is round(R): between 0 and the number
  // of lines with a remainder, and only those lines are bumped.
  const floors = entries.map(([id, c]) => {
    const floor = Math.floor(c.exact / scale);
    return { id, c, floor, remainder: c.exact - floor * scale };
  });
  const leftover = net - floors.reduce((sum, f) => sum + f.floor, 0);
  const bumped = new Set(
    [...floors]
      .sort((x, y) => y.remainder - x.remainder || (x.id < y.id ? -1 : 1))
      .slice(0, leftover)
      .map((f) => f.id),
  );

  const netA = cents(net || 0);
  return {
    totalShared: cents(paidA + paidB),
    paidA: cents(paidA),
    paidB: cents(paidB),
    categories: floors.map(({ id, c, floor }) => ({
      categoryId: id,
      paidA: cents(c.paidA),
      paidB: cents(c.paidB),
      balanceA: cents(floor + (bumped.has(id) ? 1 : 0) || 0),
    })),
    netA,
    transfer:
      netA === 0
        ? null
        : netA > 0
          ? { from: "B", to: "A", amount: netA }
          : { from: "A", to: "B", amount: negate(netA) },
  };
}

export interface LegLine {
  /** The shared category. */
  categoryId: string;
  /** For this side: positive is an inflow (they're owed in this category). */
  amount: Cents;
}

/**
 * One side's lines: every shared category with a balance, signed for that side. B's lines are the
 * exact negation of A's, so the two settlement transactions always mirror each other.
 */
export function legLines(result: SettlementResult, side: Side): LegLine[] {
  return result.categories
    .filter((c) => c.balanceA !== 0)
    .map((c) => ({ categoryId: c.categoryId, amount: side === "A" ? c.balanceA : negate(c.balanceA) }));
}

/** This side's settlement amount: positive is an inflow. */
export function legAmount(result: SettlementResult, side: Side): Cents {
  return side === "A" ? result.netA : negate(result.netA);
}

/**
 * A settlement transaction's lines once each shared category is mapped to the plan's own category:
 * lines with the same category are added up and zeros dropped. Largest first (by size, then category),
 * so both plans' transactions and the preview list them in the same order.
 */
export function combineByTarget<T extends { target: string; amount: Cents }>(
  lines: readonly T[],
): { target: string; amount: Cents }[] {
  const sums = new Map<string, number>();
  for (const line of lines) sums.set(line.target, (sums.get(line.target) ?? 0) + line.amount);
  return [...sums.entries()]
    .filter(([, amount]) => amount !== 0)
    .map(([target, amount]) => ({ target, amount: cents(amount) }))
    .sort((x, y) => Math.abs(y.amount) - Math.abs(x.amount) || (x.target < y.target ? -1 : 1));
}
