/**
 * The widths of the columns in the register and Settle up, remembered on this device. Each table has them
 * twice, since fewer columns show on a narrower screen. Widths that were set go in a CSS variable that the
 * tables' grids read (`var(--cols-…, the usual widths)`), so dragging a column doesn't render every row again.
 */

import type { CSSProperties } from "react";
import { isRoomy } from "./useBeside";

export type TableName = "one" | "all" | "settle";
export type LayoutName = TableName | `${TableName}-wide`;

interface Track {
  min: number;
  max: number;
  /** Keeps its width as the screen changes. The others share the room that's left, in proportion. */
  fixed: boolean;
  /** The least its field needs in a row that's changed in place, when that's more than the column's own least. */
  field?: number;
  /** Never narrower than the longest amount in the register (`showAmountRoom`), whatever its width was set to. */
  fitsAmounts?: boolean;
}

const px = (min: number, max = 220): Track => ({ min, max, fixed: true });
const flexible: Track = { min: 80, max: Infinity, fixed: false };
/** A date can be narrower than its field. */
const date: Track = { ...px(60), field: 124 };
const amount = px(80);
const registerAmount: Track = { ...amount, fitsAmounts: true };

/** The columns that show in each layout, in order, without the last one that holds a toggle or a button. */
export const LAYOUTS: Record<LayoutName, readonly Track[]> = {
  // Date, payee, category, amount; wide adds the memo.
  one: [date, flexible, flexible, registerAmount],
  "one-wide": [date, flexible, flexible, flexible, registerAmount],
  // The same, and wide has the account after the date.
  all: [date, flexible, flexible, registerAmount],
  "all-wide": [date, flexible, flexible, flexible, flexible, registerAmount],
  // Date, what, who paid (an initial, always one size), cost, your share; wide has the category after what, and a percentage in your share.
  settle: [px(60), flexible, px(28, 28), amount, amount],
  "settle-wide": [px(60), flexible, flexible, px(60), amount, px(108)],
};

/** The wide layout is for a roomy screen, as in their grids. */
export function layoutNow(table: TableName): LayoutName {
  return isRoomy() ? `${table}-wide` : table;
}

const canResize = (track: Track | undefined) => track !== undefined && track.max > track.min;

/** The column that gives or takes the room when the one at `index` changes: the next one that can. -1 if there's none. */
export function partnerOf(tracks: readonly Track[], index: number): number {
  return tracks.findIndex((t, i) => i > index && canResize(t));
}

/** The widths after moving the right edge of the column at `index`; the table stays as wide as it was. */
export function resized(tracks: readonly Track[], widths: readonly number[], index: number, change: number): number[] {
  const partner = partnerOf(tracks, index);
  const [a, b] = [tracks[index], tracks[partner]];
  const [wa, wb] = [widths[index], widths[partner]];
  if (!a || !b || wa === undefined || wb === undefined) return [...widths];
  // A column already past a limit, as on a small window, can stay there but not go further.
  const least = Math.min(0, Math.max(a.min - wa, wb - b.max));
  const most = Math.max(0, Math.min(a.max - wa, wb - b.min));
  const by = Math.min(most, Math.max(least, change));
  return widths.map((w, i) => (i === index ? w + by : i === partner ? w - by : w));
}

/** What the register's longest amount needs. On the page's root, where the widths that were set are worked out. */
const AMOUNT_ROOM = "--amount-room";

/** Gives the register's Amount column room for amounts this wide, in ems (`registerEms`), until the function it answers is called. */
export function showAmountRoom(ems: number) {
  const { style } = document.documentElement;
  // The rows' text size, whatever the size of what's in the grid, with a little over for the bolder weight.
  style.setProperty(AMOUNT_ROOM, `calc(${ems.toFixed(2)} * var(--text-body) + 4px)`);
  return () => void style.removeProperty(AMOUNT_ROOM);
}

/** A layout's columns as they can be dragged now: one that fits the amounts stops at the longest one. `room` is its width in pixels. */
export const tracksWithRoom = (tracks: readonly Track[], room: number): readonly Track[] =>
  tracks.map((t) => (t.fitsAmounts ? { ...t, min: Math.max(t.min, room), max: Math.max(t.max, room) } : t));

/** The room the longest amount has now, in pixels. */
export function amountRoom(): number {
  const [, ems] = /^calc\(([\d.]+)/.exec(document.documentElement.style.getPropertyValue(AMOUNT_ROOM)) ?? [];
  return ems ? Number(ems) * parseFloat(getComputedStyle(document.body).fontSize) + 4 : 0;
}

/** The widths as grid tracks. */
export function tracksCss(tracks: readonly Track[], widths: readonly number[]): string {
  return tracks
    .map((t, i) => {
      if (!t.fixed) return `minmax(0,${widths[i]}fr)`;
      return t.fitsAmounts ? `max(${widths[i]}px,var(${AMOUNT_ROOM},0px))` : `${widths[i]}px`;
    })
    .join(" ");
}

/** What was saved for a layout, or null when it isn't one width for each of its columns. */
export function parseWidths(tracks: readonly Track[], saved: string | null): number[] | null {
  try {
    const widths: unknown = JSON.parse(saved ?? "null");
    if (!Array.isArray(widths) || widths.length !== tracks.length) return null;
    if (!widths.every((w): w is number => typeof w === "number" && Number.isFinite(w) && w > 0)) return null;
    return widths.map((w, i) => (tracks[i]!.fixed ? Math.min(tracks[i]!.max, Math.max(tracks[i]!.min, w)) : w));
  } catch {
    return null;
  }
}

const key = (layout: LayoutName) => `allot-columns:${layout}`;
const variable = (layout: LayoutName) => `--cols-${layout}` as const;
const fieldsVariable = (layout: LayoutName) => `--cols-${layout}-fields` as const;

/** The widths for a row that's changed in place: the same ones, but with room for each field. */
export const fieldWidths = (tracks: readonly Track[], widths: readonly number[]) =>
  widths.map((w, i) => Math.max(w, tracks[i]?.field ?? 0));

/** For a row that's changed in place: its grid reads the widths with room for the fields. Without any, the usual ones apply. */
export const fieldsStyle = Object.fromEntries(
  (Object.keys(LAYOUTS) as LayoutName[]).map((l) => [variable(l), `var(${fieldsVariable(l)})`]),
) as CSSProperties;

export function showWidths(layout: LayoutName, widths: readonly number[]) {
  const { style } = document.documentElement;
  const tracks = LAYOUTS[layout];
  style.setProperty(variable(layout), tracksCss(tracks, widths));
  style.setProperty(fieldsVariable(layout), tracksCss(tracks, fieldWidths(tracks, widths)));
}

export function saveWidths(layout: LayoutName, widths: readonly number[]) {
  showWidths(layout, widths);
  try {
    localStorage.setItem(key(layout), JSON.stringify(widths.map((w) => Math.round(w * 10) / 10)));
  } catch {
    // Without storage the widths last until the app is reloaded.
  }
}

/** Puts a layout's usual widths back. */
export function resetWidths(layout: LayoutName) {
  document.documentElement.style.removeProperty(variable(layout));
  document.documentElement.style.removeProperty(fieldsVariable(layout));
  try {
    localStorage.removeItem(key(layout));
  } catch {
    // Without storage there was nothing saved.
  }
}

/** Uses the widths saved on this device. Runs before the first render. */
export function restoreWidths() {
  for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
    try {
      const widths = parseWidths(LAYOUTS[layout], localStorage.getItem(key(layout)));
      if (widths) showWidths(layout, widths);
    } catch {
      // Without storage the tables have their usual widths.
    }
  }
}
