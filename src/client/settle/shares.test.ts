import { describe, expect, it } from "vitest";
import { cents, negate } from "../../domain/money";
import { computeSettlement } from "../../domain/settlement";
import { owedFor, partOf, shareBps, totalsFor } from "./shares";

describe("a plan's share", () => {
  it("is the payer's share, or the rest of it for the other plan", () => {
    const item = { payerPlanId: "sam", payerShareBps: 6000 };
    expect(shareBps(item, "sam")).toBe(6000);
    expect(shareBps(item, "riley")).toBe(4000);
  });

  it("rounds to the cent the same way for a cost and a refund", () => {
    expect(partOf(35_75, 5000)).toBe(17_88);
    expect(partOf(-35_75, 5000)).toBe(-17_88);
    expect(Object.is(partOf(-100, 0), 0)).toBe(true);
  });
});

describe("what an item does to what's owed", () => {
  const item = (payerPlanId: string, sharedAmount: number, payerShareBps = 5000) => ({
    payerPlanId,
    sharedAmount,
    payerShareBps,
  });
  it("goes up by the other's share of what you paid, and down by yours of what they paid", () => {
    expect(owedFor(item("riley", 42_50), "riley")).toBe(21_25);
    expect(owedFor(item("sam", 35_75), "riley")).toBe(-17_88);
    expect(owedFor(item("riley", -157_49), "riley")).toBe(-78_75);
    expect(owedFor(item("riley", 100_00, 6000), "riley")).toBe(40_00);
    expect(owedFor(item("sam", 100_00, 6000), "riley")).toBe(-40_00);
    expect(Object.is(owedFor(item("sam", 100, 10_000), "riley"), 0)).toBe(true);
  });
});

describe("a tab's totals", () => {
  const result = computeSettlement([
    { payer: "A", categoryId: "dining", sharedAmount: cents(35_75), payerShareBps: 5000 },
    { payer: "B", categoryId: "rent", sharedAmount: cents(1000_00), payerShareBps: 6000 },
    { payer: "B", categoryId: "dining", sharedAmount: cents(-10_01), payerShareBps: 5000 },
  ]);

  it("make what's owed equal to what was paid less the share, overall and in each category", () => {
    for (const side of ["A", "B"] as const) {
      const t = totalsFor(result, side);
      expect(t.paid - t.share).toBe(t.owedToMe);
      expect(t.categories.reduce((sum, c) => sum + c.share, 0)).toBe(t.share);
    }
  });

  it("mirror each other from the two sides, and the shares add up to what was spent", () => {
    const a = totalsFor(result, "A");
    const b = totalsFor(result, "B");
    expect([a.paid, a.otherPaid, a.owedToMe]).toEqual([b.otherPaid, b.paid, negate(b.owedToMe)]);
    expect(a.share + b.share).toBe(a.paid + b.paid);
  });
});
