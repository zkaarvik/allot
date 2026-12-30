import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { hiddenMoney, hidingMoney, sumAvailable } from "./hiding";

const category = (name: string, available: number, more: { hidden?: boolean; owed?: number } = {}) => ({
  id: name,
  name,
  role: "spending" as const,
  hidden: more.hidden ?? false,
  owed: cents(more.owed ?? 0),
  available: cents(available),
});
const group = (categories: ReturnType<typeof category>[], hidden = false) => ({
  id: "later",
  name: "Later",
  hidden,
  categories,
});

describe("the money in what's being hidden", () => {
  const later = group([
    category("Gifts", 50_00),
    category("Skiing", 300_00),
    category("Golf", 0),
    category("Camping", -20_00),
    category("Sailing", 75_00, { hidden: true }),
  ]);
  const names = (...of: Parameters<typeof hidingMoney>) => hidingMoney(...of).map((c) => c.name);

  it("is what the category has, when it has any", () => {
    expect(names(later, "Skiing")).toEqual(["Skiing"]);
    expect(names(later, "Golf")).toEqual([]);
    expect(names(later, "Camping")).toEqual([]);
  });

  it("is what a group's categories have, without those already hidden or overspent", () => {
    expect(names(later, null)).toEqual(["Gifts", "Skiing"]);
    expect(sumAvailable(hidingMoney(later, null))).toBe(350_00);
  });

  it("is nothing for a category whose group is already hidden", () => {
    expect(names(group([category("Gifts", 50_00)], true), "Gifts")).toEqual([]);
  });
});

describe("the money in hidden categories", () => {
  it("adds up those the plan leaves out", () => {
    const groups = [
      group([category("Gifts", 50_00), category("Sailing", 75_00, { hidden: true })]),
      group([category("Skiing", 300_00)], true),
    ];
    expect(hiddenMoney(groups)).toBe(375_00);
  });

  it("leaves out those that still show, as they're overspent or have shared spending to settle", () => {
    const groups = [
      group([category("Gym", -45_00, { hidden: true }), category("Skiing", 30_00, { hidden: true, owed: 10_00 })]),
    ];
    expect(hiddenMoney(groups)).toBe(0);
  });
});
