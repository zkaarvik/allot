import { describe, expect, it } from "vitest";
import { activityDays, type EntryLike } from "./rows";

const entry = (id: string, at: number, more: Partial<EntryLike> = {}): EntryLike => ({
  id,
  at,
  action: "transaction.cleared",
  actor: "Sam",
  subject: null,
  undoneBy: null,
  ...more,
});
const dayOf = (at: number) => `day ${Math.floor(at / 100)}`;
const shape = (entries: EntryLike[]) =>
  activityDays(entries, dayOf).map((d) => [
    d.date,
    ...d.rows.map((r) => [r.entry, ...r.earlier].map((e) => e.id).join("+")),
  ]);

describe("the activity list's rows", () => {
  it("folds changes to the same thing that follow each other, within a day and by one person", () => {
    const same = { subject: "cleared:1" };
    expect(
      shape([
        entry("f", 150, { ...same, actor: "Riley" }),
        entry("e", 140, same),
        entry("d", 130, same),
        entry("c", 120),
        entry("b", 110, same),
        entry("a", 90, same),
      ]),
    ).toEqual([
      ["day 1", "f", "e+d", "c", "b"],
      ["day 0", "a"],
    ]);
  });

  it("never folds changes without a subject", () => {
    expect(shape([entry("b", 2), entry("a", 1)])).toEqual([["day 0", "b", "a"]]);
  });

  it("shows an undo on what it undid, unless that was on another day", () => {
    const undo = { action: "undo" };
    expect(
      shape([
        entry("undo-old", 160, undo),
        entry("undo-b", 150, undo),
        entry("b", 140, { subject: "cleared:1", undoneBy: "undo-b" }),
        entry("a", 130, { subject: "cleared:1" }),
        entry("old", 50, { undoneBy: "undo-old" }),
      ]),
    ).toEqual([
      ["day 1", "undo-old", "b", "a"],
      ["day 0", "old"],
    ]);
  });

  it("leaves out an undo and its redo, unless they were on different days", () => {
    expect(
      shape([
        entry("redo-b", 220, { action: "redo" }),
        entry("undo-b", 170, { action: "undo", undoneBy: "redo-b" }),
        entry("redo-a", 160, { action: "redo" }),
        entry("undo-a", 150, { action: "undo", undoneBy: "redo-a" }),
        entry("b", 140),
        entry("a", 130),
      ]),
    ).toEqual([
      ["day 2", "redo-b"],
      ["day 1", "undo-b", "b", "a"],
    ]);
  });

  it("keeps an undo whose change isn't loaded yet", () => {
    expect(shape([entry("undo", 1, { action: "undo" })])).toEqual([["day 0", "undo"]]);
  });
});
