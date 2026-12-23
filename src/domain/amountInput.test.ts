import { describe, expect, it } from "vitest";
import { parseAmount } from "./amountInput";
import { cents } from "./money";

const at = (text: string, current = 0) => parseAmount(text, cents(current), "CAD");

describe("parseAmount", () => {
  it("reads plain amounts, with or without $ and commas", () => {
    expect(at("250")).toBe(25000);
    expect(at("$1,250.50")).toBe(125050);
    expect(at(".5")).toBe(50);
    expect(at("12.")).toBe(1200);
    expect(at("0")).toBe(0);
  });

  it("sets a typed amount even when the field held one", () => {
    expect(at("80", 25000)).toBe(8000);
  });

  it("changes the current amount after a leading operator", () => {
    expect(at("+50", 25000)).toBe(30000);
    expect(at("-20", 25000)).toBe(23000);
    expect(at("*2", 25000)).toBe(50000);
    expect(at("/3", 10000)).toBe(3333);
  });

  it("reads a leading minus in an empty field as a negative amount", () => {
    expect(at("-20")).toBe(-2000);
    expect(at("−20")).toBe(-2000);
  });

  it("works out expressions in the usual order, with brackets", () => {
    expect(at("120 - 15.50")).toBe(10450);
    expect(at("3*40+10")).toBe(13000);
    expect(at("(3+1)*2.5")).toBe(1000);
    expect(at("+ 3 * 10", 10000)).toBe(13000);
  });

  it("rounds to the nearest cent", () => {
    expect(at("10/3")).toBe(333);
    expect(at("0.005")).toBe(1);
    expect(at("-0.005")).toBe(-1);
  });

  it("reads amounts in the plan's currency: whole yen, thousandths of a dinar", () => {
    expect(parseAmount("¥1,200", cents(0), "JPY")).toBe(1200);
    expect(parseAmount("1200.4", cents(0), "JPY")).toBe(1200);
    expect(parseAmount("+50", cents(1200), "JPY")).toBe(1250);
    expect(parseAmount("/3", cents(1000), "JPY")).toBe(333);
    expect(parseAmount("€12.50", cents(0), "EUR")).toBe(1250);
    expect(parseAmount("1.2345", cents(0), "BHD")).toBe(1235);
  });

  it("refuses text that isn't an amount", () => {
    for (const text of ["", "  ", "abc", "1..2", "5+", "*", "(2", "2)", "1/0", "1e5", "2 3"]) {
      expect(at(text), text).toBeNull();
    }
  });
});
