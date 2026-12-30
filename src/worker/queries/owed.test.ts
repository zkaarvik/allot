import { describe, expect, it } from "vitest";
import { owedByCategory } from "./owed";

type Row = Parameters<typeof owedByCategory>[1][number];

/** Something Sam paid for, split evenly, with no shared category and not on a tab. */
const item = (changes: Partial<Row> = {}): Row => ({
  pairId: "pair",
  planAId: "sam",
  payerPlanId: "sam",
  sharedAmount: 4000,
  payerShareBps: 5000,
  sharedCategoryId: null,
  sharedCategoryName: null,
  tabId: null,
  isDefault: null,
  ownCategoryId: "sam-household",
  ...changes,
});
const groceries = { sharedCategoryId: "groceries", sharedCategoryName: "Groceries" };
const mapping = (categoryId: string) => [
  { kind: "import" as const, categoryId, sharedCategoryId: "groceries", name: "Food" },
];

/** The categories the plans list, which leaves out income. */
const listed = new Set(["sam-household", "sam-gifts", "sam-food", "riley-food", "riley-fun"]);

const both = (rows: Row[]) => {
  const plans = [
    owedByCategory("sam", rows, mapping("sam-food"), listed),
    owedByCategory("riley", rows, mapping("riley-food"), listed),
  ] as const;
  const [sam, riley] = plans.map(({ owed, unplaced }) =>
    [...owed.values(), ...unplaced.map((u) => u.amount)].reduce((sum, amount) => sum + amount, 0),
  );
  return { sam: plans[0], riley: plans[1], totals: [sam, riley] };
};

describe("what's owed for items with no shared category yet", () => {
  it("is in the payer's own category, and in the other plan without one", () => {
    const { sam, riley, totals } = both([item(), item({ ...groceries, sharedAmount: 8000 })]);
    expect(Object.fromEntries(sam.owed)).toEqual({ "sam-household": 2000, "sam-food": 4000 });
    expect(sam.unplaced).toEqual([]);
    expect(Object.fromEntries(riley.owed)).toEqual({ "riley-food": -4000 });
    expect(riley.unplaced).toEqual([{ sharedCategoryId: null, name: "", amount: -2000 }]);
    expect(totals).toEqual([6000, -6000]);
  });

  it.each([null, "sam-pay"])("has no category in either plan when the payer's is %s, which isn't listed", (own) => {
    const { sam, riley } = both([item({ ownCategoryId: own })]);
    expect(sam).toEqual({ owed: new Map(), unplaced: [{ sharedCategoryId: null, name: "", amount: 2000 }] });
    expect(riley).toEqual({ owed: new Map(), unplaced: [{ sharedCategoryId: null, name: "", amount: -2000 }] });
  });

  it("comes to the same in both plans when the cents don't split evenly", () => {
    const { totals } = both([
      item({ sharedAmount: 1001 }),
      item({ sharedAmount: 333, ownCategoryId: "sam-gifts" }),
      item({ sharedAmount: 777, payerPlanId: "riley", ownCategoryId: "riley-fun" }),
      item({ sharedAmount: 555, ...groceries }),
    ]);
    expect(totals[0]).toBe(-totals[1]!);
    // Half of 10.01 + 3.33 + 5.55, less half of 7.77.
    expect(totals[0]).toBe(556);
  });
});
