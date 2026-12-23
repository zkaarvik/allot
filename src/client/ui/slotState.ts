import type { Cents } from "../../domain/money";

export type SlotKind = "overspent" | "empty" | "low" | "partial" | "full";

export interface SlotState {
  kind: SlotKind;
  /** How much of the slot is filled, from 0 to 1. */
  fill: number;
}

/** The smallest visible fill, so a category with a little money left never looks empty. */
export const MIN_FILL = 0.08;

/** Less than this share left is low. A category that nothing was spent from has all of it left, so it never is. */
export const LOW_SHARE = 0.2;

/**
 * Works out how a category's slot looks.
 * `funded` is the share of the category's money still available (from the budget engine), from 0 to 1.
 * The amount decides the state; `funded` only decides how far the slot is filled.
 */
export function slotState(available: Cents, funded: number): SlotState {
  if (available < 0) return { kind: "overspent", fill: 1 };
  if (available === 0) return { kind: "empty", fill: 0 };
  const share = Number.isFinite(funded) ? Math.min(Math.max(funded, 0), 1) : 1;
  if (share >= 1) return { kind: "full", fill: 1 };
  return { kind: share < LOW_SHARE ? "low" : "partial", fill: Math.max(share, MIN_FILL) };
}
