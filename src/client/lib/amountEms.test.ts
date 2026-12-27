import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { amountEms, columnEms, registerEms } from "./amountEms";

const row = (assigned: number, available: number) => ({ assigned: cents(assigned), available: cents(available) });

describe("the room the plan's amounts need", () => {
  it("goes by the longest amount in each column, a minus included", () => {
    const rows = [row(300_00, 12_345_67), row(-1_234_56, 5_00)];
    expect(columnEms(rows, "CAD")).toEqual({
      assigned: amountEms(cents(-1_234_56), "CAD"),
      available: amountEms(cents(12_345_67), "CAD"),
    });
    expect(amountEms(cents(-1_234_56), "CAD")).toBeGreaterThan(amountEms(cents(1_234_56), "CAD"));
  });

  it("leaves a phone's 90px Assigned column as it is up to $9,999.99", () => {
    // 16px text, with 7px either side.
    expect(amountEms(cents(9_999_99), "CAD") * 16 + 14).toBeLessThanOrEqual(90);
    expect(amountEms(cents(10_000_00), "CAD") * 16 + 14).toBeGreaterThan(90);
  });

  it("is nothing for a plan without categories", () => {
    expect(columnEms([], "CAD")).toEqual({ assigned: 0, available: 0 });
  });
});

describe("the room the register's amounts need", () => {
  const t = (amount: number, ...lines: number[]) => ({ amount, lines: lines.map((l) => ({ amount: l })) });

  it("goes by the longest amount, with the sign that money in has too", () => {
    const long = amountEms(cents(-123_456_78), "CAD");
    expect(registerEms([t(-5_00, -5_00), t(123_456_78, 123_456_78)], "CAD")).toBe(long);
    expect(registerEms([t(-123_456_78, -123_456_78)], "CAD")).toBe(long);
  });

  it("counts a split's lines, which can be longer than their total", () => {
    expect(registerEms([t(-1_00, -123_456_78, 123_455_78)], "CAD")).toBe(amountEms(cents(-123_456_78), "CAD"));
  });

  it("is nothing without transactions", () => {
    expect(registerEms([], "CAD")).toBe(0);
  });
});
