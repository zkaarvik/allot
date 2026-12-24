import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { categoryTotals, planTotals } from "./totals";

const groceries = { assigned: cents(300_00), activity: cents(-232_34), available: cents(167_66) };
const gifts = { assigned: cents(0), activity: cents(20_00), available: cents(-5_00) };

describe("plan totals", () => {
  it("adds up a group, with spending above zero and refunds taken off it", () => {
    expect(categoryTotals([groceries, gifts])).toEqual({ assigned: 300_00, spent: 212_34, available: 162_66 });
  });

  it("is a plain $0.00 for a group without categories", () => {
    expect(Object.is(categoryTotals([]).spent, 0)).toBe(true);
  });

  it("counts spending that needs a category in the plan's totals", () => {
    const view = {
      groups: [{ categories: [groceries] }, { categories: [gifts] }],
      uncategorised: cents(-64_20),
      uncategorisedAvailable: cents(-64_20),
    };
    expect(planTotals(view)).toEqual({ assigned: 300_00, spent: 276_54, available: 98_46 });
  });
});
