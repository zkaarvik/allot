import { describe, expect, it } from "vitest";
import { addMonths, isMonth, monthName, monthOf, monthRange, DEFAULT_TIME_ZONE, todayIn } from "./months";

describe("months", () => {
  it("reads the month from a date", () => {
    expect(monthOf("2026-12-13")).toBe("2026-12");
    expect(() => monthOf("2026-13-01")).toThrow("2026-12-13");
  });

  it("checks the YYYY-MM format", () => {
    expect(isMonth("2026-12")).toBe(true);
    expect(isMonth("2026-00")).toBe(false);
    expect(isMonth("2026-1")).toBe(false);
  });

  it("adds and subtracts months across years", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2027-01", -1)).toBe("2026-12");
    expect(addMonths("2026-06", -18)).toBe("2024-12");
  });

  it("lists a range of months, inclusive", () => {
    expect(monthRange("2026-11", "2027-02")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
    expect(monthRange("2027-02", "2026-11")).toEqual([]);
  });

  it("works out today in Vancouver, not UTC", () => {
    // 2027-01-01 05:00 UTC is still New Year's Eve in Vancouver.
    expect(todayIn(DEFAULT_TIME_ZONE, Date.UTC(2027, 0, 1, 5))).toBe("2026-12-31");
  });
});

describe("monthName", () => {
  it("leaves out the year in the same year", () => {
    expect(monthName("2026-12", "2026-03")).toBe("December");
    expect(monthName("2027-01", "2026-12")).toBe("January 2027");
  });
});
