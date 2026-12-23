import { describe, expect, it } from "vitest";
import { placeAt } from "./lastPlace";

const at = (path: string, search: object = {}) => placeAt(`/plans/p1${path}`, search, "2026-12");

describe("what an address leaves to return to", () => {
  it("is the month, unless it's this month", () => {
    expect(at("/2026-10")).toEqual({ month: "2026-10" });
    // Set to undefined, so it replaces an earlier month.
    expect(at("/2026-12")).toStrictEqual({ month: undefined });
  });

  it("is the account, without its search", () => {
    expect(at("/accounts/a1", { q: "costco" })).toEqual({ accounts: { accountId: "a1" } });
  });

  it("tells All accounts from the accounts' own address, which is the list on a phone", () => {
    expect(at("/accounts", { view: "all", q: "costco" })).toEqual({ accounts: { view: "all" } });
    expect(at("/accounts")).toEqual({ accounts: {} });
  });

  it("is the report with its dates and filters", () => {
    const search = { report: "trend", range: "this-year", categories: ["c1"] };
    expect(at("/reports", search)).toEqual({ reports: search });
  });

  it("is nothing for other sections", () => {
    for (const path of ["", "/", "/settings", "/import/report", "/2026-13"]) expect(at(path)).toBeNull();
  });
});
