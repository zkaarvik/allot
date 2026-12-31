import { describe, expect, it } from "vitest";
import { NEEDS_CATEGORY } from "../../domain/registerSearch";
import {
  approvalsShown,
  filterQuery,
  NO_FILTERS,
  panelFilterCount,
  type RegisterFilters,
  registerFiltersSchema,
} from "./registerFilters";

const today = "2026-12-18";

describe("registerFiltersSchema", () => {
  it("reads a search that looks like a number as text", () => {
    expect(registerFiltersSchema.parse({ q: 42 }).q).toBe("42");
  });

  it("leaves out what it doesn't know, keeping the rest", () => {
    const parsed = registerFiltersSchema.parse({
      q: "costco",
      status: "lost",
      from: "yesterday",
      min: -5,
      range: "all",
      categories: "c1",
    });
    expect(parsed).toEqual({ q: "costco" });
  });
});

describe("filterQuery", () => {
  it("is null when nothing is filtered", () => {
    expect(filterQuery({}, today)).toBeNull();
    expect(filterQuery(NO_FILTERS, today)).toBeNull();
    expect(filterQuery({ q: "  ", categories: [] }, today)).toBeNull();
  });

  it("works out a range's dates from today", () => {
    expect(filterQuery({ range: "last-month" }, today)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(filterQuery({ range: "custom", from: "2026-02-01", to: "2026-01-01" }, today)).toEqual({
      from: "2026-01-01",
      to: "2026-02-01",
    });
  });

  it("puts amounts the wrong way round in order", () => {
    expect(filterQuery({ min: 5000, max: 1000 }, today)).toEqual({ min: "1000", max: "5000" });
    expect(filterQuery({ min: 0 }, today)).toEqual({ min: "0" });
  });

  it("passes over the accounts filter in one account's register", () => {
    expect(filterQuery({ accounts: ["b", "a"] }, today)).toEqual({ accounts: "a,b" });
    expect(filterQuery({ accounts: ["b", "a"] }, today, "c")).toBeNull();
  });
});

describe("approvalsShown", () => {
  const shown = (filters: RegisterFilters) => approvalsShown(filterQuery(filters, today));

  it("is everything without filters, and what needs a category when that's the only one", () => {
    expect(shown({})).toBe("all");
    expect(shown({ categories: [NEEDS_CATEGORY] })).toBe("needs-category");
    expect(shown({ categories: [NEEDS_CATEGORY, "groceries"] })).toBe("none");
    expect(shown({ categories: [NEEDS_CATEGORY], q: "costco" })).toBe("none");
    expect(shown({ status: "pending" })).toBe("none");
  });
});

describe("panelFilterCount", () => {
  it("counts each filter once, without the search and Shared", () => {
    expect(panelFilterCount({ q: "x", shared: "to_share" })).toBe(0);
    expect(
      panelFilterCount({
        categories: ["a", "b"],
        min: 0,
        max: 100,
        range: "this-year",
        status: "cleared",
        accounts: ["a"],
      }),
    ).toBe(5);
    expect(panelFilterCount({ accounts: ["a"] }, "c")).toBe(0);
  });
});
