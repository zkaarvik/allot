import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import type { MonthCategory } from "../lib/plan";
import { quickAssignOptions, reachableTargets, targetShortfall, underTarget } from "./quickAssign";

const category = (fields: Partial<MonthCategory>): MonthCategory =>
  ({
    id: "groceries",
    name: "Groceries",
    role: "spending",
    hidden: false,
    monthlyTarget: null,
    assigned: cents(0),
    activity: cents(0),
    available: cents(0),
    overspent: cents(0),
    funded: 0,
    lastAssigned: cents(0),
    lastSpent: cents(0),
    averageSpent: null,
    ...fields,
  }) as MonthCategory;

describe("quick-assign", () => {
  it("offers last month's amounts, the average, and the target", () => {
    const options = quickAssignOptions(
      category({
        lastAssigned: cents(60000),
        lastSpent: cents(58212),
        averageSpent: { months: 3, amount: cents(61003) },
        monthlyTarget: 65000,
      }),
    );
    expect(options.map((o) => [o.id, o.amount])).toEqual([
      ["last-assigned", 60000],
      ["last-spent", 58212],
      ["average-spent", 61003],
      ["target", 65000],
    ]);
  });

  it("names the average by the months it covers, and leaves it out when there's none", () => {
    const average = (averageSpent: MonthCategory["averageSpent"]) =>
      quickAssignOptions(category({ averageSpent })).find((o) => o.id === "average-spent");
    expect(average({ months: 2, amount: cents(45000) })).toMatchObject({ label: "2-month average", amount: 45000 });
    expect(average(null)).toBeUndefined();
  });

  it("leaves out last month's spending when that month hasn't happened yet", () => {
    const ids = (lastSpent: MonthCategory["lastSpent"]) =>
      quickAssignOptions(category({ lastSpent })).map((option) => option.id);
    expect(ids(null)).toEqual(["last-assigned"]);
    expect(ids(cents(0))).toEqual(["last-assigned", "last-spent"]);
  });

  it("brings an overspent category to $0.00 by assigning more", () => {
    const zero = quickAssignOptions(category({ assigned: cents(20000), available: cents(-3842) })).find(
      (o) => o.id === "zero",
    );
    expect(zero).toMatchObject({ amount: 23842, label: "Bring Available to zero" });
  });

  it("brings a category with money left to $0.00 by assigning less, but never below $0.00", () => {
    expect(
      quickAssignOptions(category({ assigned: cents(20000), available: cents(5000) })).find((o) => o.id === "zero")
        ?.amount,
    ).toBe(15000);
    // Money carried in from last month can't be taken back by this month's assigned amount alone.
    expect(
      quickAssignOptions(category({ assigned: cents(0), available: cents(5000) })).find((o) => o.id === "zero"),
    ).toBeUndefined();
  });
});

describe("targets", () => {
  it("say how much is missing, and nothing for a category without one", () => {
    expect(underTarget(category({ assigned: cents(10000), monthlyTarget: 50000 }))).toBe(40000);
    expect(underTarget(category({ assigned: cents(-20000), monthlyTarget: 50000 }))).toBe(70000);
    expect(underTarget(category({ assigned: cents(60000), monthlyTarget: 50000 }))).toBe(0);
    // Money carried over can be moved out, which takes Assigned below zero.
    expect(underTarget(category({ assigned: cents(-20000), monthlyTarget: null }))).toBe(0);
  });

  it("assigns all targets only where the assigned amount is short", () => {
    const shortfall = targetShortfall([
      category({ id: "a", assigned: cents(10000), monthlyTarget: 50000 }),
      category({ id: "b", assigned: cents(60000), monthlyTarget: 50000 }),
      category({ id: "c", assigned: cents(0), monthlyTarget: null }),
    ]);
    expect(shortfall).toEqual({ amounts: [{ categoryId: "a", amount: 50000 }], total: 40000, count: 1 });
  });

  it("can all be reached only while enough money is waiting", () => {
    const short = [
      category({ id: "a", assigned: cents(35000), monthlyTarget: 100000 }),
      category({ id: "b", assigned: cents(0), monthlyTarget: 5000 }),
    ];
    expect(reachableTargets(short, cents(70000))).toMatchObject({ total: 70000, count: 2 });
    expect(reachableTargets(short, cents(69999))).toBeNull();
    expect(reachableTargets(short, cents(-100))).toBeNull();
  });

  it("have nothing to reach once each is met", () => {
    expect(reachableTargets([category({ assigned: cents(5000), monthlyTarget: 5000 })], cents(70000))).toBeNull();
    expect(reachableTargets([], cents(0))).toBeNull();
  });
});
