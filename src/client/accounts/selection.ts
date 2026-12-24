/** Which register rows are selected for a bulk edit (product plan §5.3). */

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
