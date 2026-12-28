/**
 * Undoing a settlement can't itself be undone, so it's asked about first, wherever it's undone from: Settle up, the
 * activity list, the message after settling, or Ctrl-Z. The plan's layout shows the question (`UndoSettlement`).
 */
import { useSyncExternalStore } from "react";

export interface SettlementUndo {
  /** The settlement in words, such as "Settled the Japan trip tab: Riley owed Sam $50.00". */
  settlement: string;
  undo: () => void;
}

let asked: SettlementUndo | null = null;
const listeners = new Set<() => void>();

function set(next: SettlementUndo | null) {
  asked = next;
  for (const listener of listeners) listener();
}

export const askToUndoSettlement = (question: SettlementUndo) => set(question);
export const closeSettlementUndo = () => set(null);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The settlement being asked about, if any. */
export const useSettlementUndo = () => useSyncExternalStore(subscribe, () => asked);

/** The settlements made here since the app was opened, by activity ID, in the words of their messages. */
const madeHere = new Map<string, string>();

/** Remembers a change if it's a settlement, for its message's Undo and Ctrl-Z, which know only its ID. */
export function rememberSettlement(change: { activityId: string; action: string; summary: string }) {
  const settlement = settlementIn(change);
  if (settlement) madeHere.set(change.activityId, settlement);
}

/** A change's words if it's a settlement. */
export const settlementIn = ({ action, summary }: { action: string; summary: string }) =>
  action === "settlement.settle" ? summary : undefined;

export const settlementMadeHere = (activityId: string) => madeHere.get(activityId);
