/** The activity list's rows: days, with repeated changes to the same thing folded into one, and undos shown on what they undid. */

export interface EntryLike {
  id: string;
  at: number;
  action: string;
  actor: string | null;
  /** What an everyday change set; null when it isn't one that folds. */
  subject: string | null;
  undoneBy: string | null;
}

export interface ActivityRow<E> {
  /** The latest of them, which says how it ended up. */
  entry: E;
  /** The ones before it that it folds in, newest first. */
  earlier: E[];
}

export interface ActivityDay<E> {
  date: string;
  rows: ActivityRow<E>[];
}

const UNDOS = new Set(["undo", "settlement.undo"]);

export function activityDays<E extends EntryLike>(
  entries: readonly E[],
  dayOf: (at: number) => string,
): ActivityDay<E>[] {
  // An undo from the same day is told by the row it undid. A later one keeps its row, as that day's change.
  const undidAt = new Map(entries.flatMap((e) => (e.undoneBy ? [[e.undoneBy, e.at] as const] : [])));
  const days: ActivityDay<E>[] = [];
  for (const entry of entries) {
    const date = dayOf(entry.at);
    const target = UNDOS.has(entry.action) ? undidAt.get(entry.id) : undefined;
    if (target !== undefined && dayOf(target) === date) continue;
    let day = days.at(-1);
    if (day?.date !== date) days.push((day = { date, rows: [] }));
    const last = day.rows.at(-1);
    if (last && repeats(last.entry, entry)) last.earlier.push(entry);
    else day.rows.push({ entry, earlier: [] });
  }
  return days;
}

/** Whether both changed the same thing, by the same person, and still count. */
const repeats = (a: EntryLike, b: EntryLike) =>
  Boolean(a.subject) && a.subject === b.subject && a.actor === b.actor && !a.undoneBy && !b.undoneBy;
