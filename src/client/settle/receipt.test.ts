import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { computeSettlement } from "../../domain/settlement";
import { receiptOf, receiptText } from "./receipt";

const sharedName = new Map([
  ["g", "Groceries"],
  ["d", "Dining out"],
]);
const item = (payer: "A" | "B", categoryId: string, amount: number, payerShareBps = 5000) => ({
  payer,
  categoryId,
  sharedAmount: cents(amount),
  payerShareBps,
});
const receipt = (items: ReturnType<typeof item>[], from = "2026-11-19", to = "2026-12-05") =>
  receiptOf({
    tabName: "Everyday expenses",
    date: "2026-12-24",
    spending: { from, to },
    result: computeSettlement(items),
    personA: "Sam",
    personB: "Riley",
    sharedName,
    currency: "CAD",
  });

describe("receiptOf", () => {
  it("names both people, from the side of whoever pays", () => {
    expect(receipt([item("A", "g", 100_00), item("B", "d", 40_00)])).toEqual({
      tabName: "Everyday expenses",
      settledOn: "Settled Dec 24, 2026",
      spending: "Spending from Nov 19 to Dec 5",
      headline: "Riley pays Sam",
      amount: "$30.00",
      owes: "Riley owes",
      lines: [
        { label: "Groceries", details: ["Sam paid $100.00"], amount: "$50.00" },
        { label: "Dining out", details: ["Riley paid $40.00"], amount: "−$20.00" },
      ],
      total: {
        label: "Total",
        details: ["Sam paid $100.00, Riley paid $40.00", "Riley's share is $70.00"],
        amount: "$30.00",
      },
    });
  });

  it("turns round when the first plan pays, and leaves out the total of one category", () => {
    const r = receipt([item("B", "g", 80_00, 2500)]);
    expect(r).toMatchObject({ headline: "Sam pays Riley", amount: "$60.00", owes: "Sam owes", total: null });
    expect(r.lines).toEqual([
      { label: "Groceries", details: ["Riley paid $80.00", "Sam's share is $60.00"], amount: "$60.00" },
    ]);
  });

  it("says which days the spending covers", () => {
    const items = [item("A", "g", 100_00)];
    expect(receipt(items, "2026-12-05", "2026-12-05").spending).toBe("Spending on Dec 5");
    expect(receipt(items, "2025-12-30", "2026-01-04").spending).toBe("Spending from Dec 30, 2025 to Jan 4");
  });

  it("says when nothing is owed, and never says you", () => {
    const r = receipt([item("A", "g", 50_00), item("B", "d", 50_00)]);
    expect(r).toMatchObject({ headline: "All square", amount: null });
    expect(receiptText(r)).not.toMatch(/\byou/i);
  });
});
