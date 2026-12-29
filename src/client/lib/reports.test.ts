import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  earlierDates,
  fromFirstUsed,
  fullMonths,
  loadFigures,
  netWorthChanges,
  periodLabel,
  rangeDates,
  reportDates,
  type ReportSearch,
  toCsv,
} from "./reports";

describe("rangeDates", () => {
  const today = "2026-12-18";
  it("works out each preset from today", () => {
    expect(rangeDates({ range: "this-month" }, today, null)).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(rangeDates({ range: "last-month" }, today, null)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(rangeDates({ range: "12-months" }, today, null)).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(rangeDates({ range: "last-year" }, today, null)).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    expect(rangeDates({ range: "3-months" }, "2027-02-10", null)).toEqual({ from: "2026-12-01", to: "2027-02-28" });
    expect(rangeDates({ range: "all" }, today, "2016-03-04")).toEqual({ from: "2016-03-04", to: "2026-12-31" });
  });
  it("puts a custom range the right way round", () => {
    expect(rangeDates({ range: "custom", from: "2026-06-30", to: "2026-01-01" }, today, null)).toEqual({
      from: "2026-01-01",
      to: "2026-06-30",
    });
  });
});

describe("netWorthChanges", () => {
  it("counts from before the first month, so the total is what the months add up to", () => {
    expect(netWorthChanges([1200, 1100, 1500], 1000)).toEqual({ months: [200, -100, 400], total: 500 });
    expect(netWorthChanges([1200], 1000)).toEqual({ months: [200], total: 200 });
    expect(netWorthChanges([1200, 1100], 0)).toEqual({ months: [1200, -100], total: 1100 });
  });
  it("counts from the end of the plan's first month, which has nothing before it", () => {
    expect(netWorthChanges([1200, 1100, 1500], null)).toEqual({ months: [null, -100, 400], total: 300 });
    expect(netWorthChanges([1200], null)).toEqual({ months: [null], total: 0 });
  });
});

describe("reportDates", () => {
  const today = "2026-12-18";
  const custom = (from: string, to: string, first: string | null = "2016-03-04") =>
    reportDates({ range: "custom", from, to }, today, first);
  it("keeps a custom range from the plan's first month to today", () => {
    expect(custom("2024-02-10", "2025-06-30")).toEqual({ from: "2024-02-10", to: "2025-06-30" });
    expect(custom("0002-01-01", "2026-12-31")).toEqual({ from: "2016-03-01", to: today });
    expect(custom("2026-01-01", "0202-12-31")).toEqual({ from: "2016-03-01", to: "2026-01-01" });
    expect(custom("2026-01-01", "9999-12-31")).toEqual({ from: "2026-01-01", to: today });
    expect(custom("2027-01-01", "2027-06-30")).toEqual({ from: today, to: today });
    expect(custom("0002-01-01", "2026-12-31", null)).toEqual({ from: "2026-01-01", to: today });
  });
  it("ends the presets at today too", () => {
    expect(reportDates({ range: "this-month" }, today, null)).toEqual({ from: "2026-12-01", to: today });
    expect(reportDates({ range: "this-year" }, "2026-03-04", null)).toEqual({ from: "2026-01-01", to: "2026-03-04" });
    expect(reportDates({ range: "all" }, today, "2016-03-04")).toEqual({ from: "2016-03-04", to: today });
    expect(reportDates({ range: "all" }, today, "2027-01-05")).toEqual({ from: today, to: today });
    expect(reportDates({ range: "last-year" }, today, "2026-03-04")).toEqual({ from: "2025-01-01", to: "2025-12-31" });
  });
});

describe("loadFigures", () => {
  afterEach(() => vi.unstubAllGlobals());
  /** What's asked for: each request's name and what it's narrowed to. */
  const asked = (search: Partial<ReportSearch>) => {
    vi.stubGlobal("fetch", async () => Response.json({ rows: [] }));
    const client = new QueryClient();
    loadFigures(client, "p1", { report: "spending", range: "this-month", ...search }, "2026-12-18");
    return client
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey.slice(3));
  };
  const query = { from: "2026-12-01", to: "2026-12-18" };
  it("has each report's figures, with the filters they need", () => {
    expect(asked({})).toEqual([["spending", query]]);
    expect(asked({ report: "trend", mine: true })).toEqual([["spending", { ...query, mine: "true" }]]);
    expect(asked({ report: "cashflow", accounts: ["a1", "a2"] })).toEqual([
      ["spending", { ...query, accounts: "a1,a2" }],
      ["income", { ...query, accounts: "a1,a2" }],
    ]);
    expect(asked({ report: "income", mine: true })).toEqual([["income", query]]);
    expect(asked({ report: "net-worth" })).toEqual([["net-worth", { ...query, from: "2026-11-01" }]]);
  });
  it("waits for the plan's first date where the figures depend on it", () => {
    expect(asked({ range: "all" })).toEqual([]);
    expect(asked({ range: "custom", from: "2026-01-01", to: "2026-06-30" })).toEqual([]);
    expect(asked({ report: "changes" })).toEqual([]);
  });
});

describe("the months a report by month counts", () => {
  const months = ["2026-09", "2026-10", "2026-11", "2026-12"];
  it("starts at the first month with anything in it, and keeps empty ones after it", () => {
    expect(fromFirstUsed(months, new Set(["2026-10", "2026-12"]))).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(fromFirstUsed(months, new Set(["2026-09"]))).toEqual(months);
    expect(fromFirstUsed(months, new Set())).toEqual(months);
  });
  it("averages only months covered from first day to last", () => {
    expect(fullMonths(months, { from: "2026-09-01", to: "2026-12-21" })).toEqual(["2026-09", "2026-10", "2026-11"]);
    expect(fullMonths(months, { from: "2026-09-04", to: "2026-12-31" })).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(fullMonths(["2026-12"], { from: "2026-12-01", to: "2026-12-21" })).toEqual([]);
  });
});

describe("earlierDates", () => {
  const first = "2016-03-04";
  it("compares the same days, earlier", () => {
    expect(earlierDates("this-month", { from: "2026-12-01", to: "2026-12-21" }, first)).toEqual({
      from: "2026-11-01",
      to: "2026-11-21",
    });
    expect(earlierDates("3-months", { from: "2026-10-01", to: "2026-12-21" }, first)).toEqual({
      from: "2026-07-01",
      to: "2026-09-21",
    });
    expect(earlierDates("12-months", { from: "2026-01-01", to: "2026-12-21" }, first)).toEqual({
      from: "2025-01-01",
      to: "2025-12-21",
    });
    expect(earlierDates("this-year", { from: "2026-01-01", to: "2026-03-04" }, first)).toEqual({
      from: "2025-01-01",
      to: "2025-03-04",
    });
    expect(earlierDates("last-year", { from: "2025-01-01", to: "2025-12-31" }, first)).toEqual({
      from: "2024-01-01",
      to: "2024-12-31",
    });
  });
  it("compares whole months with whole ones, and stops at a shorter month's end", () => {
    expect(earlierDates("last-month", { from: "2026-11-01", to: "2026-11-30" }, first)).toEqual({
      from: "2026-10-01",
      to: "2026-10-31",
    });
    expect(earlierDates("this-month", { from: "2026-03-01", to: "2026-03-30" }, first)).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
  });
  it("takes as many days just before, for dates that start partway through a month", () => {
    expect(earlierDates("custom", { from: "2026-12-11", to: "2026-12-20" }, first)).toEqual({
      from: "2026-12-01",
      to: "2026-12-10",
    });
  });
  it("has nothing to compare with before the plan began", () => {
    expect(earlierDates("this-month", { from: "2026-12-01", to: "2026-12-21" }, "2026-11-02")).toBeNull();
    expect(earlierDates("all", { from: "2016-03-04", to: "2026-12-21" }, first)).toBeNull();
    expect(earlierDates("this-month", { from: "2026-12-01", to: "2026-12-21" }, null)).toBeNull();
  });
});

describe("periodLabel", () => {
  it("names dates as briefly as they allow", () => {
    const label = (from: string, to: string) => periodLabel({ from, to }, "2026-12-21");
    expect(label("2026-11-01", "2026-11-21")).toBe("Nov 1–21");
    expect(label("2026-10-01", "2026-10-31")).toBe("October 2026");
    expect(label("2026-07-01", "2026-09-21")).toBe("Jul 1 to Sep 21");
    expect(label("2025-01-01", "2025-12-21")).toBe("Jan 1 to Dec 21, 2025");
    expect(label("2025-11-01", "2025-11-21")).toBe("Nov 1–21, 2025");
    expect(label("2025-11-10", "2026-01-05")).toBe("Nov 10, 2025 to Jan 5");
    expect(label("2024-01-01", "2024-12-31")).toBe("2024");
    expect(label("2026-11-21", "2026-11-21")).toBe("Nov 21");
  });
});

describe("toCsv", () => {
  it("writes amounts as plain decimals and quotes what needs it", () => {
    const csv = toCsv(
      {
        columns: ["Payee", "Income"],
        rows: [
          ["Acme, Inc.", 123456],
          ['The "Best"', -5],
        ],
      },
      2,
    );
    expect(csv).toBe('Payee,Income\r\n"Acme, Inc.",1234.56\r\n"The ""Best""",-0.05\r\n');
    expect(toCsv({ columns: ["A"], rows: [[1200]] }, 0)).toBe("A\r\n1200\r\n");
  });

  it("keeps a payee that looks like a formula as text, and amounts as numbers", () => {
    expect(
      toCsv(
        {
          columns: ["Payee", "Spent"],
          rows: [
            ["=1+1", -500],
            ["+1 604", 0],
            ["A-1", 0],
            ["−5.0%", 0],
          ],
        },
        2,
      ),
    ).toBe("Payee,Spent\r\n'=1+1,-5.00\r\n'+1 604,0.00\r\nA-1,0.00\r\n-5.0%,0.00\r\n");
  });
});
