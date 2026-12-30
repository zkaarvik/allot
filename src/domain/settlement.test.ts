import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cents, negate } from "./money";
import {
  combineByTarget,
  computeSettlement,
  legAmount,
  legLines,
  parseShareBps,
  usualShareOf,
  type SettlementItem,
} from "./settlement";

const $ = (n: number) => cents(Math.round(n * 100)); // dollars → cents
const sam = (cat: string, amount: number, bps = 5000): SettlementItem => ({
  payer: "A",
  categoryId: cat,
  sharedAmount: $(amount),
  payerShareBps: bps,
});
const riley = (cat: string, amount: number, bps = 5000): SettlementItem => ({ ...sam(cat, amount, bps), payer: "B" });

describe("computeSettlement", () => {
  it("settles a month of shared spending: Riley owes Sam 127.23", () => {
    // A = Sam, B = Riley. Made-up amounts.
    const items = [
      riley("Charging", 12),
      riley("Household", 84.35),
      riley("Groceries", 47.2),
      sam("Groceries", 36.4),
      sam("Treats", 5.15),
      sam("Groceries", 62.85),
      sam("Groceries", 8.99),
      sam("Restaurants", 41.5),
      sam("Bills", 90),
      sam("Electricity", 118.24),
      sam("Household", 19.6),
      sam("Groceries", 15.28),
    ];
    const s = computeSettlement(items);
    expect(s.paidA).toBe($(398.01));
    expect(s.paidB).toBe($(143.55));
    expect(s.totalShared).toBe($(541.56));
    expect(s.transfer).toEqual({ from: "B", to: "A", amount: $(127.23) });

    const byCat = Object.fromEntries(s.categories.map((c) => [c.categoryId, c.balanceA]));
    expect(byCat["Bills"]).toBe($(45));
    expect(byCat["Charging"]).toBe($(-6));
    expect(byCat["Restaurants"]).toBe($(20.75));
    // Groceries: (36.40 + 62.85 + 8.99 + 15.28 − 47.20) / 2 = 38.16
    expect(byCat["Groceries"]).toBe($(38.16));
  });

  it("treats refunds as negative expenses", () => {
    const s = computeSettlement([sam("Household", 100), sam("Household", -22.4)]);
    expect(s.netA).toBe($(38.8));
  });

  it("supports custom shares: other partner owes all", () => {
    const s = computeSettlement([sam("Gifts", 40, 0)]);
    expect(s.transfer).toEqual({ from: "B", to: "A", amount: $(40) });
  });

  it("is all square when nothing is owed", () => {
    const s = computeSettlement([sam("Groceries", 50), riley("Groceries", 50)]);
    expect(s.transfer).toBeNull();
    expect(s.categories[0]?.balanceA).toBe(0);
  });

  it("rounds the net once, half away from zero", () => {
    // 0.01 tab 50/50 → 0.005 → 0.01
    expect(computeSettlement([sam("X", 0.01)]).netA).toBe($(0.01));
    expect(computeSettlement([riley("X", 0.01)]).netA).toBe($(-0.01));
    // Two half-cents in different categories add to exactly one cent, not two.
    const s = computeSettlement([sam("X", 0.01), sam("Y", 0.01)]);
    expect(s.netA).toBe($(0.01));
    expect(s.categories.reduce((t, c) => t + c.balanceA, 0)).toBe($(0.01));
  });

  // ---- properties ----

  const itemArb = fc.record({
    payer: fc.constantFrom<"A" | "B">("A", "B"),
    categoryId: fc.constantFrom("Groceries", "Bills", "Treats", "Vacation", "Car"),
    // −$5,000.00 … $5,000.00 in whole cents
    sharedAmount: fc.integer({ min: -500_000, max: 500_000 }).map(cents),
    payerShareBps: fc.oneof(fc.constant(5000), fc.integer({ min: 0, max: 10_000 })),
  });

  it("category lines always sum to the net, in whole cents", async () => {
    await fc.assert(
      fc.property(fc.array(itemArb, { maxLength: 60 }), (items) => {
        const s = computeSettlement(items);
        const sum = s.categories.reduce((t, c) => t + c.balanceA, 0);
        expect(sum).toBe(s.netA);
        for (const c of s.categories) expect(Number.isSafeInteger(c.balanceA)).toBe(true);
      }),
    );
  });

  it("net is within half a cent of the exact value", async () => {
    await fc.assert(
      fc.property(fc.array(itemArb, { maxLength: 60 }), (items) => {
        // In ten-thousandths of a cent, so the sum is whole numbers and an exact half stays one.
        const exact = items.reduce(
          (t, i) => t + (i.payer === "A" ? 1 : -1) * i.sharedAmount * (10_000 - i.payerShareBps),
          0,
        );
        expect(Math.abs(computeSettlement(items).netA * 10_000 - exact)).toBeLessThanOrEqual(5_000);
      }),
    );
  });

  it("swapping partners negates everything", async () => {
    await fc.assert(
      fc.property(fc.array(itemArb, { maxLength: 40 }), (items) => {
        const a = computeSettlement(items);
        const b = computeSettlement(
          items.map((i) => ({ ...i, payer: i.payer === "A" ? ("B" as const) : ("A" as const) })),
        );
        expect(b.netA + a.netA).toBe(0);
      }),
    );
  });

  it("does not depend on item order", async () => {
    await fc.assert(
      fc.property(fc.array(itemArb, { maxLength: 40 }), fc.integer(), (items, seed) => {
        const shuffled = [...items].sort((x, y) => ((x.sharedAmount * seed) % 7) - ((y.sharedAmount * seed) % 7));
        const a = computeSettlement(items);
        const b = computeSettlement(shuffled);
        expect(b.netA).toBe(a.netA);
        const map = (s: typeof a) => Object.fromEntries(s.categories.map((c) => [c.categoryId, c.balanceA]));
        expect(map(b)).toEqual(map(a));
      }),
    );
  });
});

describe("legs", () => {
  it("mirrors A and B and sums each leg to its net", () => {
    const s = computeSettlement([sam("G", 100), riley("D", 30), sam("H", 0.01)]);
    const a = legLines(s, "A");
    const b = legLines(s, "B");
    expect(a.map((l) => l.amount)).toEqual(b.map((l) => negate(l.amount)));
    expect(a.reduce((t, l) => t + l.amount, 0)).toBe(legAmount(s, "A"));
    expect(legAmount(s, "B")).toBe(negate(legAmount(s, "A")));
  });

  it("combines lines that map to the same category and drops what cancels out", () => {
    expect(
      combineByTarget([
        { target: "food", amount: cents(500) },
        { target: "home", amount: cents(-200) },
        { target: "food", amount: cents(300) },
        { target: "x", amount: cents(100) },
        { target: "x", amount: cents(-100) },
      ]),
    ).toEqual([
      { target: "food", amount: cents(800) },
      { target: "home", amount: cents(-200) },
    ]);
    expect(
      combineByTarget([
        { target: "a", amount: cents(-1) },
        { target: "b", amount: cents(5) },
      ]).map((l) => l.target),
    ).toEqual(["b", "a"]);
  });
});

describe("usualShareOf", () => {
  it("is 50/50 when no one's share is set", () => {
    expect(usualShareOf({ usualSplitPlanId: null, usualSplitBps: 5_000 }, "a")).toBe(5_000);
  });
  it("gives the set member their share and the other the rest", () => {
    const u = { usualSplitPlanId: "a", usualSplitBps: 6_000 };
    expect(usualShareOf(u, "a")).toBe(6_000);
    expect(usualShareOf(u, "b")).toBe(4_000);
  });
});

describe("a typed share", () => {
  it("is read in hundredths of a percent, with or without the sign", () => {
    expect(["0", "60", "33.33", " 1.1 % ", "100%", ".5"].map(parseShareBps)).toEqual([
      0, 6_000, 3_333, 110, 10_000, 50,
    ]);
  });
  it("is refused when it's empty, over 100, negative, too precise or not a number", () => {
    for (const text of ["", " ", "%", ".", "100.01", "-5", "33.333", "1e1", "half"])
      expect(parseShareBps(text), text).toBeNull();
  });
});
