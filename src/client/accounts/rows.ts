/**
 * What the register and the transactions to approve above it share: their columns, whether rows are
 * changed in place, which row is being changed, and moving from row to row with the keyboard. One row at a
 * time is changed, in either list.
 */
import { useCallback, useEffect, useState } from "react";
import type { Field } from "./EditRow";

/**
 * The columns on a wider screen. All accounts adds an Account column where there's room; elsewhere the
 * account goes under the payee. The usual date column is wide enough
 * for a date field when a row is changed in place; one set narrower widens in that row (`fieldsStyle`). Rows to approve end with an Approve or Categorize button instead
 * of the cleared toggle. The category column fits "Needs a category" with the shared marker beside it.
 * The amounts' column grows for the longest one listed (`showAmountRoom`), which takes room from the names.
 * These are the usual widths; ones set by dragging a column's edge come first (`lib/columnWidths.ts`, which lists
 * the same columns). What waits to be approved follows the register's, and the last column is as wide in both
 * (it fits Categorize), so categories and amounts line up from one list to the other.
 */
export const columns = {
  one: "grid-cols-[var(--cols-one,130px_minmax(0,1.2fr)_minmax(0,1.4fr)_max(100px,var(--amount-room,0px)))_88px] roomy:grid-cols-[var(--cols-one-wide,130px_minmax(0,1.3fr)_minmax(0,1.2fr)_minmax(0,0.9fr)_max(100px,var(--amount-room,0px)))_88px]",
  all: "grid-cols-[var(--cols-all,130px_minmax(0,1.2fr)_minmax(0,1.2fr)_max(100px,var(--amount-room,0px)))_88px] roomy:grid-cols-[var(--cols-all-wide,130px_minmax(0,0.8fr)_minmax(0,1.1fr)_minmax(0,1.5fr)_minmax(0,0.5fr)_max(100px,var(--amount-room,0px)))_88px]",
  approveOne:
    "grid-cols-[var(--cols-one,130px_minmax(0,1.2fr)_minmax(0,1.4fr)_max(100px,var(--amount-room,0px)))_88px] roomy:grid-cols-[var(--cols-one-wide,130px_minmax(0,1.3fr)_minmax(0,1.2fr)_minmax(0,0.9fr)_max(100px,var(--amount-room,0px)))_88px]",
  approveAll:
    "grid-cols-[var(--cols-all,130px_minmax(0,1.2fr)_minmax(0,1.2fr)_max(100px,var(--amount-room,0px)))_88px] roomy:grid-cols-[var(--cols-all-wide,130px_minmax(0,0.8fr)_minmax(0,1.1fr)_minmax(0,1.5fr)_minmax(0,0.5fr)_max(100px,var(--amount-room,0px)))_88px]",
};

const WIDE = "(min-width: 40rem)";
export const isWide = () => window.matchMedia(WIDE).matches;

/** Whether rows can be changed in place: on a wider screen. On a phone a row opens the dialog. */
export function useWide() {
  const [wide, setWide] = useState(isWide);
  useEffect(() => {
    const media = window.matchMedia(WIDE);
    const update = () => setWide(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return wide;
}

/** The row being changed in place, whether it has changes that aren't saved, and how often leaving it was held back. One asked for before it's `ready` opens once it is. */
export function useRowEditing(ready: boolean) {
  const [editing, setEditing] = useState<{ id: string; focus: Field; lineId?: string | undefined } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [nudge, setNudge] = useState(0);
  const hold = useCallback(() => setNudge((n) => n + 1), []);
  return {
    editing: ready ? editing : null,
    /** A row was asked for, and opens once it's ready. Keys pressed until then are for its fields, not shortcuts. */
    opening: !ready && editing !== null,
    dirty,
    nudge,
    setDirty,
    hold,
    /** Changes a row in place, with the cursor in one of its cells or one of a split line's, unless a row has changes that aren't saved: then that row asks first. */
    edit: (id: string, focus: Field, lineId?: string) => {
      if (editing && dirty) {
        if (editing.id !== id) hold();
        return;
      }
      setDirty(false);
      setEditing({ id, focus, lineId });
    },
    done: () => {
      setDirty(false);
      setEditing(null);
    },
  };
}

export type RowEditing = ReturnType<typeof useRowEditing>;

/** Which way a shortcut key moves: J and K always, the arrows only from a row, as they scroll the page otherwise. */
export function moveOf(key: string, fromRow: boolean): 1 | -1 | null {
  if (key === "j" || (fromRow && key === "arrowdown")) return 1;
  if (key === "k" || (fromRow && key === "arrowup")) return -1;
  return null;
}

/** Puts the focus on a row, by its payee's button, clear of what stays at the top. Answers whether there was one. */
export function focusRow(row: Element | null | undefined): boolean {
  const button = row?.querySelector<HTMLElement>("button");
  if (!row || !button) return false;
  button.focus({ preventScroll: true });
  row.scrollIntoView({ block: "nearest" });
  return true;
}

/** The rows on the page of what waits to be approved (`data-approve`) or of the register (`data-register`), in order. */
export const rowsOf = (list: "approve" | "register") => [...document.querySelectorAll(`[data-${list}]`)];

/** The transaction whose row in that list has the focus. */
export const focusedIn = (list: "approve" | "register") =>
  document.activeElement?.closest(`[data-${list}]`)?.getAttribute(`data-${list}`) ?? null;
