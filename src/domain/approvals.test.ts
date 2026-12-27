import { describe, expect, it } from "vitest";
import { needsCategory, type PairCandidate, suggestedCategories, transferPairs, usuallyShared } from "./approvals";

describe("needsCategory", () => {
  const line = (categoryId: string | null) => ({ categoryId });
  it("asks for one on spending in a budget account", () => {
    expect(needsCategory({ onBudget: true, otherOnBudget: null, lines: [line(null)] })).toBe(true);
    expect(needsCategory({ onBudget: true, otherOnBudget: null, lines: [line("c1")] })).toBe(false);
    expect(needsCategory({ onBudget: true, otherOnBudget: null, lines: [line("c1"), line(null)] })).toBe(true);
  });
  it("never asks in a tracking account", () => {
    expect(needsCategory({ onBudget: false, otherOnBudget: null, lines: [line(null)] })).toBe(false);
    expect(needsCategory({ onBudget: false, otherOnBudget: true, lines: [line(null)] })).toBe(false);
  });
  it("asks only on the budget side of a transfer to a tracking account", () => {
    expect(needsCategory({ onBudget: true, otherOnBudget: true, lines: [line(null)] })).toBe(false);
    expect(needsCategory({ onBudget: true, otherOnBudget: false, lines: [line(null)] })).toBe(true);
    expect(needsCategory({ onBudget: true, otherOnBudget: false, lines: [line("c1")] })).toBe(false);
  });
});

describe("usuallyShared", () => {
  it("takes at least two shared, and more than half", () => {
    const of = (payeeId: string, shared: number, uses: number) => ({ payeeId, shared, uses });
    expect([...usuallyShared([of("once", 1, 1), of("half", 5, 10), of("most", 6, 10), of("both", 2, 2)])]).toEqual([
      "most",
      "both",
    ]);
  });
});

describe("suggestedCategories", () => {
  it("chooses the category used most, then the latest", () => {
    const map = suggestedCategories([
      { payeeId: "p1", categoryId: "groceries", uses: 5, lastDate: "2026-11-01" },
      { payeeId: "p1", categoryId: "household", uses: 2, lastDate: "2026-12-01" },
      { payeeId: "p2", categoryId: "dining", uses: 3, lastDate: "2026-10-01" },
      { payeeId: "p2", categoryId: "coffee", uses: 3, lastDate: "2026-12-01" },
    ]);
    expect(map.get("p1")).toBe("groceries");
    expect(map.get("p2")).toBe("coffee");
    expect(map.has("p3")).toBe(false);
  });
});

describe("transferPairs", () => {
  const t = (id: string, accountId: string, date: string, amount: number, toApprove = true): PairCandidate => ({
    id,
    accountId,
    date,
    amount,
    toApprove,
  });

  it("pairs money out of one account with the same amount into another", () => {
    const pairs = transferPairs([t("scotia", "chequing", "2026-12-03", -50000), t("bmo", "card", "2026-12-05", 50000)]);
    expect(pairs.get("scotia")).toBe("bmo");
    expect(pairs.get("bmo")).toBe("scotia");
  });

  it("leaves out the same account, other amounts, dates too far apart, and two approved ones", () => {
    expect(transferPairs([t("a", "x", "2026-12-03", -100), t("b", "x", "2026-12-03", 100)]).size).toBe(0);
    expect(transferPairs([t("a", "x", "2026-12-03", -100), t("b", "y", "2026-12-03", 101)]).size).toBe(0);
    expect(transferPairs([t("a", "x", "2026-12-01", -100), t("b", "y", "2026-12-06", 100)]).size).toBe(0);
    expect(transferPairs([t("a", "x", "2026-12-03", -100, false), t("b", "y", "2026-12-03", 100, false)]).size).toBe(0);
    expect(transferPairs([t("a", "x", "2026-12-03", -100, false), t("b", "y", "2026-12-03", 100)]).get("b")).toBe("a");
  });

  it("uses each transaction once, preferring two waiting, then the closest date", () => {
    const pairs = transferPairs([
      t("out1", "chequing", "2026-12-03", -2500),
      t("out2", "chequing", "2026-12-04", -2500),
      t("in-approved", "card", "2026-12-04", 2500, false),
      t("in-waiting", "card", "2026-12-06", 2500),
    ]);
    // Both waiting wins over a closer date; the other out pairs with what's left.
    expect(pairs.get("in-waiting")).toBe("out2");
    expect(pairs.get("in-approved")).toBe("out1");
  });
});
