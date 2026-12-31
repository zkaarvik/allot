import { describe, expect, it } from "vitest";
import {
  changes,
  type Mappings,
  matchStarting,
  savedMappings,
  settleTarget,
  startingCategories,
  suggest,
} from "./categoryMappings";

const own = [
  { id: "gro", name: "🛒 Groceries" },
  { id: "caf", name: "Coffee" },
  { id: "rent", name: "Rent" },
];
const shared = [
  { id: "S-gro", name: "Groceries" },
  { id: "S-rent", name: "Rent" },
];
const none: Mappings = { counts: {}, settles: {} };

describe("a plan's shared category mappings", () => {
  it("settles into the category chosen, else the only one in it", () => {
    expect(settleTarget({ counts: { gro: "S-gro" }, settles: {} }, "S-gro", own)?.id).toBe("gro");
    expect(settleTarget({ counts: { gro: "S-gro", caf: "S-gro" }, settles: {} }, "S-gro", own)).toBeNull();
    expect(
      settleTarget({ counts: { gro: "S-gro", caf: "S-gro" }, settles: { "S-gro": "caf" } }, "S-gro", own)?.id,
    ).toBe("caf");
    expect(settleTarget(none, "S-gro", own)).toBeNull();
  });

  it("leaves out other plans' mappings and categories that are gone", () => {
    const row = { planId: "A", kind: "import" as const, categoryId: "gro", sharedCategoryId: "S-gro" };
    expect(
      savedMappings([row, { ...row, planId: "B", categoryId: "caf" }, { ...row, categoryId: "deleted" }], "A", own),
    ).toEqual({ counts: { gro: "S-gro" }, settles: {} });
  });

  it("sends only what's different, and nothing for a change put back", () => {
    const saved: Mappings = { counts: { gro: "S-gro", rent: "S-rent" }, settles: { "S-gro": "gro" } };
    expect(changes(saved, { counts: { gro: null, rent: "S-rent", caf: null }, settles: { "S-gro": "caf" } })).toEqual({
      import: [{ categoryId: "gro", sharedCategoryId: null }],
      settlement: [{ sharedCategoryId: "S-gro", categoryId: "caf" }],
    });
    expect(changes(saved, { counts: { ...saved.counts }, settles: { ...saved.settles } })).toEqual({
      import: [],
      settlement: [],
    });
  });

  it("suggests by name without changing a choice already made", () => {
    expect(suggest(none, own, shared).counts).toEqual({ gro: "S-gro", rent: "S-rent" });
    const chosen: Mappings = { counts: { gro: "S-rent" }, settles: {} };
    expect(suggest(chosen, own, shared).counts.gro).toBe("S-rent");
  });

  it("starts from the plan's likely ones, each matched to where it came from", () => {
    const plan = [...own, { id: "rent2", name: "🏠 RENT" }, { id: "net", name: "Internet" }];
    const starting = startingCategories([...own, { id: "net", name: "Internet" }]);
    expect(starting).toEqual([
      { name: "Groceries", from: ["gro"] },
      { name: "Rent", from: ["rent"] },
      { name: "Internet", from: ["net"] },
    ]);
    // Two that could be the rent aren't guessed between.
    expect(startingCategories(plan).map((c) => c.name)).toEqual(["Groceries", "Internet"]);
    expect(matchStarting(starting, [...shared, { id: "S-net", name: "internet" }])).toEqual([
      { categoryId: "gro", sharedCategoryId: "S-gro" },
      { categoryId: "rent", sharedCategoryId: "S-rent" },
      { categoryId: "net", sharedCategoryId: "S-net" },
    ]);
  });
});
