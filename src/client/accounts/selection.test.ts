import { describe, expect, it } from "vitest";
import { markNotCleared, NOTHING, SELECT_LIMIT, toggled } from "./selection";

const order = ["a", "b", "c", "d", "e"];
const ids = (s: { ids: ReadonlySet<string> }) => [...s.ids].sort();

describe("toggled", () => {
  it("ticks and unticks one row", () => {
    const one = toggled(NOTHING, order, "b", true, false);
    expect(ids(one)).toEqual(["b"]);
    expect(ids(toggled(one, order, "b", false, false))).toEqual([]);
  });
  it("ticks a range with shift, either way, and unticks one the same way", () => {
    const from = toggled(NOTHING, order, "d", true, false);
    const range = toggled(from, order, "b", true, true);
    expect(ids(range)).toEqual(["b", "c", "d"]);
    expect(ids(toggled(range, order, "c", false, true))).toEqual(["d"]);
  });
  it("ticks one row when the range's start is gone", () => {
    expect(ids(toggled({ ids: new Set(["x"]), anchor: "x" }, order, "c", true, true))).toEqual(["c", "x"]);
  });
  it("stops at the limit", () => {
    const many = Array.from({ length: SELECT_LIMIT + 20 }, (_, i) => `t${i}`);
    const first = toggled(NOTHING, many, "t0", true, false);
    expect(toggled(first, many, many.at(-1)!, true, true).ids.size).toBe(SELECT_LIMIT);
  });
});

describe("markNotCleared", () => {
  it("says which showed as only cleared", () => {
    const change = markNotCleared([
      { id: "a", cleared: "cleared" },
      { id: "b", cleared: "reconciled" },
      { id: "c", cleared: "uncleared" },
    ]);
    expect(change).toEqual({ kind: "cleared", cleared: false, shownCleared: ["a"] });
  });
});
