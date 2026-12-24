import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { type MonthView, withAssigned } from "./plan";

const category = (id: string, assigned: number, activity: number, available: number) => ({
  id,
  name: id,
  role: "spending" as const,
  hidden: false,
  monthlyTarget: null,
  assigned: cents(assigned),
  activity: cents(activity),
  available: cents(available),
  overspent: cents(0),
  funded: 0,
});

const view = {
  month: "2026-12",
  waiting: cents(40000),
  income: cents(0),
  assigned: cents(70000),
  uncategorised: cents(0),
  uncategorisedAvailable: cents(0),
  overspentIn: cents(0),
  needCategory: { count: 0, total: cents(0) },
  groups: [
    {
      id: "g",
      name: "Everyday",
      system: null,
      hidden: false,
      categories: [category("groceries", 70000, -73842, -3842)],
    },
  ],
} as unknown as MonthView;

describe("withAssigned", () => {
  it("moves the change between Waiting for a job and the category, as the server will", () => {
    const next = withAssigned(view, "groceries", 5000);
    expect(next.waiting).toBe(35000);
    expect(next.assigned).toBe(75000);
    expect(next.groups[0]?.categories[0]).toMatchObject({ assigned: 75000, available: 1158 });
    expect(next.groups[0]?.categories[0]?.funded).toBeGreaterThan(0);
  });

  it("leaves the view alone for no change", () => {
    expect(withAssigned(view, "groceries", 0)).toBe(view);
  });
});
