import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { categoryTotals, overspendingTaken, planTotals } from "./totals";

const groceries = { assigned: cents(300_00), activity: cents(-232_34), available: cents(167_66) };
const gifts = { assigned: cents(0), activity: cents(20_00), available: cents(-5_00) };

describe("plan totals", () => {
  it("adds up a group, with spending above zero and refunds taken off it", () => {
    expect(categoryTotals([groceries, gifts])).toEqual({ assigned: 300_00, spent: 212_34, available: 162_66 });
  });

  it("is a plain $0.00 for a group without categories", () => {
    expect(Object.is(categoryTotals([]).spent, 0)).toBe(true);
  });

  it("counts spending that needs a category in the plan's Spent, but not in its Available", () => {
    const view = {
      groups: [{ categories: [groceries] }, { categories: [gifts] }],
      uncategorised: cents(-64_20),
    };
    expect(planTotals(view)).toEqual({ assigned: 300_00, spent: 276_54, available: 162_66 });
  });
});

describe("last month's overspending", () => {
  it("is said in this month, whose money it lowered", () => {
    expect(overspendingTaken({ month: "2026-12", overspentIn: 50_00 }, "2026-12")).toBe(50_00);
  });

  it("is left out when there was none", () => {
    expect(overspendingTaken({ month: "2026-12", overspentIn: 0 }, "2026-12")).toBeNull();
  });

  it("is left out of other months, which show today's money too", () => {
    expect(overspendingTaken({ month: "2026-11", overspentIn: 50_00 }, "2026-12")).toBeNull();
    expect(overspendingTaken({ month: "2027-01", overspentIn: 50_00 }, "2026-12")).toBeNull();
  });
});
