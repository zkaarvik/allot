import { describe, expect, it } from "vitest";
import type { SharedState } from "../lib/sharing";
import { markCleared, markNotCleared, NOTHING, SELECT_LIMIT, SHARED_LOCKED, shareRefusal, toggled } from "./selection";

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

describe("markCleared", () => {
  it("says which showed as not cleared", () => {
    const change = markCleared([
      { id: "a", cleared: "cleared" },
      { id: "b", cleared: "reconciled" },
      { id: "c", cleared: "uncleared" },
    ]);
    expect(change).toEqual({ kind: "cleared", cleared: true, shownUncleared: ["c"] });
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

describe("shareRefusal", () => {
  const line = (state: SharedState | null, amount = -10_00) => ({ amount, shared: state && { state } });
  const of = (...lines: ReturnType<typeof line>[]) => ({ transferAccountId: null, lines });

  it("allows sharing, and unsharing what isn't on a tab", () => {
    expect(shareRefusal(of(line(null)), true)).toBeNull();
    expect(shareRefusal(of(line("to_share"), line(null)), true)).toBeNull();
  });
  it("says why each other one can't be", () => {
    expect(shareRefusal({ ...of(line(null)), transferAccountId: "savings" }, true)).toMatch(/^Transfers/);
    expect(shareRefusal(of(line(null)), false)).toMatch(/tracking accounts/);
    expect(shareRefusal(of(line(null, 0)), true)).toMatch(/no amount/);
  });
  it("says what to do first when any line is on a tab or settled", () => {
    expect(shareRefusal(of(line(null), line("on_tab")), true)).toBe(SHARED_LOCKED.on_tab);
    expect(shareRefusal(of(line("on_tab"), line("settled")), true)).toBe(SHARED_LOCKED.settled);
  });
});
