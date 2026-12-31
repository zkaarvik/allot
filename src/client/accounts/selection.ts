/** Which register rows are selected for a bulk edit (product plan §5.3), which of a row's lines sharing it changes, and why it can't be. */
import type { RegisterTransaction } from "../lib/register";
import { type SharedState, transactionSharedState } from "../lib/sharing";

/** The most one bulk edit takes: the server's `BULK_LIMIT`. */
export const SELECT_LIMIT = 500;

export interface Selection {
  ids: ReadonlySet<string>;
  /** The row last ticked, where a shift-click's range starts. */
  anchor: string | null;
}

export const NOTHING: Selection = { ids: new Set(), anchor: null };

/** Ticks or unticks a row; with shift, every row between it and the last one ticked. `order` is the rows as listed. */
export function toggled(
  selection: Selection,
  order: readonly string[],
  id: string,
  on: boolean,
  range: boolean,
): Selection {
  const ids = new Set(selection.ids);
  const start = range && selection.anchor !== null ? order.indexOf(selection.anchor) : -1;
  const end = order.indexOf(id);
  const changed = start < 0 || end < 0 ? [id] : order.slice(Math.min(start, end), Math.max(start, end) + 1);
  for (const each of changed) {
    if (!on) ids.delete(each);
    else if (ids.size < SELECT_LIMIT) ids.add(each);
  }
  return { ids, anchor: id };
}

/** Marks the selected rows cleared, saying which showed as not cleared: one that already is gets read again. */
export function markCleared(selected: readonly Pick<RegisterTransaction, "id" | "cleared">[]) {
  return {
    kind: "cleared" as const,
    cleared: true,
    shownUncleared: selected.filter((t) => t.cleared === "uncleared").map((t) => t.id),
  };
}

/** Marks the selected rows not cleared, saying which showed as only cleared: one reconciled since then stays reconciled. */
export function markNotCleared(selected: readonly Pick<RegisterTransaction, "id" | "cleared">[]) {
  return {
    kind: "cleared" as const,
    cleared: false,
    shownCleared: selected.filter((t) => t.cleared === "cleared").map((t) => t.id),
  };
}

/** The lines a row's shared toggle changes: ticking shares every line not shared yet; unticking, every line not on a tab yet. */
export function sharedLineIds(
  t: { lines: readonly { id: string; amount: number; shared: { state: SharedState } | null }[] },
  on: boolean,
) {
  return t.lines
    .filter((l) => (on ? l.shared === null && l.amount !== 0 : l.shared?.state === "to_share"))
    .map((l) => l.id);
}

/** What to do first to change whether a transaction is shared, once it's on a tab or settled. */
export const SHARED_LOCKED: Record<Exclude<SharedState, "to_share">, string> = {
  on_tab: "On a tab. To unshare it, take it off the tab on the Settle up screen first.",
  settled: "Settled. To change it, undo the settlement first.",
};

type Shareable = Pick<RegisterTransaction, "transferAccountId"> & {
  lines: readonly { amount: number; shared: { state: SharedState } | null }[];
};

/** Why a transaction has nothing to share, or null when it does: only a budget account's own spending or income can be shared. */
export function nothingToShare(t: Shareable, onBudget: boolean): string | null {
  if (t.transferAccountId) return "Transfers can't be shared.";
  if (!onBudget) return "Transactions in tracking accounts can't be shared.";
  return t.lines.some((l) => l.amount !== 0) ? null : "There's no amount to share.";
}

/** Why S can't share a transaction or unshare it, or null when it can. */
export function shareRefusal(t: Shareable, onBudget: boolean): string | null {
  const state = transactionSharedState(t.lines);
  return state === "on_tab" || state === "settled" ? SHARED_LOCKED[state] : nothingToShare(t, onBudget);
}
