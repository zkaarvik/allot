import { describe, expect, it } from "vitest";
import { scheduleFrequencies } from "../db/schema";
import { matchSchedules, nextScheduledDate, scheduledDates } from "./schedule";

describe("nextScheduledDate", () => {
  it.each([
    ["daily", "2026-12-01", "2026-12-18", "2026-12-19"],
    ["weekly", "2026-12-04", "2026-12-18", "2026-12-25"],
    ["everyOtherWeek", "2026-12-04", "2026-12-18", "2027-01-01"],
    ["every4Weeks", "2026-12-04", "2026-12-18", "2027-01-01"],
    ["monthly", "2026-01-01", "2026-12-18", "2027-01-01"],
    ["everyOtherMonth", "2026-01-15", "2026-12-18", "2027-01-15"],
    ["every3Months", "2026-01-15", "2026-12-18", "2027-01-15"],
    ["every4Months", "2026-03-15", "2026-12-18", "2027-03-15"],
    ["twiceAYear", "2026-01-15", "2026-12-18", "2027-01-15"],
    ["yearly", "2024-12-20", "2026-12-20", "2027-12-20"],
    ["everyOtherYear", "2024-12-20", "2026-12-19", "2026-12-20"],
  ] as const)("%s from %s, after %s, is %s", (frequency, first, after, next) => {
    expect(nextScheduledDate(frequency, first, after)).toBe(next);
  });

  it("starts on the first date, and a one-off ends there", () => {
    expect(nextScheduledDate("never", "2026-12-20", "2026-12-19")).toBe("2026-12-20");
    expect(nextScheduledDate("never", "2026-12-20", "2026-12-20")).toBeNull();
  });

  it("keeps the 31st after a shorter month", () => {
    expect(nextScheduledDate("monthly", "2026-01-31", "2026-01-31")).toBe("2026-02-28");
    expect(nextScheduledDate("monthly", "2026-01-31", "2026-02-28")).toBe("2026-03-31");
    expect(nextScheduledDate("yearly", "2024-02-29", "2027-02-28")).toBe("2028-02-29");
  });

  it("pairs twice a month 15 days apart", () => {
    expect(nextScheduledDate("twiceAMonth", "2026-12-01", "2026-12-01")).toBe("2026-12-16");
    expect(nextScheduledDate("twiceAMonth", "2026-12-01", "2026-12-16")).toBe("2027-01-01");
    expect(nextScheduledDate("twiceAMonth", "2027-01-15", "2027-01-30")).toBe("2027-02-15");
    expect(nextScheduledDate("twiceAMonth", "2027-01-15", "2027-02-15")).toBe("2027-02-28");
    expect(nextScheduledDate("twiceAMonth", "2027-01-31", "2027-01-31")).toBe("2027-02-16");
  });

  it("always moves forward, for every frequency", () => {
    for (const frequency of scheduleFrequencies) {
      let date: string | null = "2026-01-31";
      for (let i = 0; i < 40 && date; i++) {
        const next = nextScheduledDate(frequency, "2026-01-31", date);
        if (next) expect(next > date).toBe(true);
        date = next;
      }
    }
  });
});

describe("scheduledDates", () => {
  it("lists what's due, up to a limit", () => {
    const rent = { frequency: "monthly" as const, firstDate: "2026-01-01", nextDate: "2026-10-01" };
    expect(scheduledDates(rent, "2026-12-18", 100)).toEqual(["2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(scheduledDates(rent, "2026-12-18", 2)).toEqual(["2026-10-01", "2026-11-01"]);
    expect(scheduledDates({ ...rent, nextDate: "2027-01-01" }, "2026-12-18", 100)).toEqual([]);
  });
});

describe("matchSchedules", () => {
  const rent = { id: "rent", accountId: "chequing", transferAccountId: null, amount: -180000, nextDate: "2027-01-01" };
  const payment = {
    id: "payment",
    accountId: "chequing",
    transferAccountId: "visa",
    amount: -50000,
    nextDate: "2027-01-03",
  };
  const bank = (id: string, accountId: string, date: string, amount: number) => ({ id, accountId, date, amount });

  it("pairs the same amount in the same account within 4 days", () => {
    expect(matchSchedules([bank("a", "chequing", "2026-12-30", -180000)], [rent])).toEqual(new Map([["a", "rent"]]));
    expect(matchSchedules([bank("a", "chequing", "2026-12-27", -180000)], [rent]).size).toBe(0);
    expect(matchSchedules([bank("a", "chequing", "2026-12-30", -180001)], [rent]).size).toBe(0);
    expect(matchSchedules([bank("a", "visa", "2026-12-30", -180000)], [rent]).size).toBe(0);
  });

  it("uses each schedule once, for the closest date", () => {
    const found = matchSchedules(
      [bank("far", "chequing", "2026-12-29", -180000), bank("near", "chequing", "2026-12-31", -180000)],
      [rent],
    );
    expect(found).toEqual(new Map([["near", "rent"]]));
  });

  it("pairs either side of a scheduled transfer", () => {
    expect(matchSchedules([bank("in", "visa", "2027-01-02", 50000)], [payment])).toEqual(new Map([["in", "payment"]]));
    expect(matchSchedules([bank("out", "chequing", "2027-01-02", -50000)], [payment])).toEqual(
      new Map([["out", "payment"]]),
    );
    expect(matchSchedules([bank("out", "visa", "2027-01-02", -50000)], [payment]).size).toBe(0);
    expect(
      matchSchedules(
        [bank("out", "chequing", "2027-01-02", -50000), bank("in", "visa", "2027-01-03", 50000)],
        [payment],
      ),
    ).toEqual(
      new Map([
        ["in", "payment"],
        ["out", "payment"],
      ]),
    );
  });
});
