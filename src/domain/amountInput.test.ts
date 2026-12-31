import { describe, expect, it } from "vitest";
import { notAnAmount, parseAmount } from "./amountInput";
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

  it("reads a comma before one or two last digits as a decimal comma", () => {
    expect(at("12,5")).toBe(1250);
    expect(at("12,50")).toBe(1250);
    expect(at("12,")).toBe(1200);
    expect(at(",5")).toBe(50);
    expect(at("1250,50")).toBe(125050);
    expect(at("1.250,50")).toBe(125050);
    expect(at("1.250.000,50 $")).toBe(125000050);
    expect(at("-12,50")).toBe(-1250);
    expect(at("+12,50", 25000)).toBe(26250);
    expect(at("12,50 + 1,250.25")).toBe(126275);
    expect(parseAmount("12,50", cents(0), "BHD")).toBe(12500);
  });

  it("reads a comma before three digits as a thousands separator", () => {
    expect(at("1,250")).toBe(125000);
    expect(at("1,250,000")).toBe(125000000);
    expect(at("1,250.")).toBe(125000);
  });

  it("refuses a comma that's neither", () => {
    for (const text of ["12,3456", "1,23.00", "1.23,45", "1250,500", "0,500", "1,2,3", "1,,250", ",", "12, 50"]) {
      expect(at(text), text).toBeNull();
    }
    expect(parseAmount("12,50", cents(0), "JPY")).toBeNull();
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
    expect(parseAmount("+50", cents(1200), "JPY")).toBe(1250);
    expect(parseAmount("/3", cents(1000), "JPY")).toBe(333);
    expect(parseAmount("€12.50", cents(0), "EUR")).toBe(1250);
    expect(parseAmount("1.2345", cents(0), "BHD")).toBe(1235);
  });

  it("refuses a number with decimals in a currency that has none, and says so", () => {
    for (const text of ["1500.50", "¥1,500.5", "-1500.50", "+1500.5", "0.4"]) {
      expect(parseAmount(text, cents(0), "JPY"), text).toBeNull();
      expect(notAnAmount(text, cents(0), "JPY"), text).toBe(`"${text}" isn't an amount: Japanese yen has no decimals.`);
    }
    expect(parseAmount("+0.5", cents(1200), "JPY")).toBeNull();
    expect(parseAmount("1,500.00", cents(0), "JPY")).toBe(1500);
    expect(parseAmount("1000 * 1.1", cents(0), "JPY")).toBe(1100);
    expect(parseAmount("1000 / 3", cents(0), "JPY")).toBe(333);
  });

  it("refuses text that isn't an amount", () => {
    for (const text of ["", "  ", "abc", "1..2", "5+", "*", "(2", "2)", "1/0", "1e5", "2 3"]) {
      expect(at(text), text).toBeNull();
    }
  });

  it("tells an amount too large to keep from text that isn't one", () => {
    const wrong = (text: string, current = 0) => notAnAmount(text, cents(current), "CAD");
    expect(at("99999999999999")).toBeNull();
    expect(wrong("99999999999999")).toBe('"99999999999999" is too large.');
    expect(wrong("+99999999999999", 25000)).toBe('"+99999999999999" is too large.');
    expect(at("999,999,999.99")).toBe(99_999_999_999);
    for (const text of ["1,000,000,000", "-1000000000", "5,000,000,000,000.00", "999999999 + 1"]) {
      expect(at(text), text).toBeNull();
      expect(wrong(text), text).toBe(`"${text}" is too large.`);
    }
    expect(at("+1", 99_999_999_999)).toBeNull();
    expect(wrong(" abc ")).toBe('"abc" isn\'t an amount.');
    expect(wrong("1/0")).toBe('"1/0" isn\'t an amount.');
  });

  it("refuses a number too small to keep, instead of reading it as zero", () => {
    for (const text of ["0.001", "$0.001", "-0.001", "+0.004"]) {
      expect(at(text), text).toBeNull();
      expect(notAnAmount(text, cents(0), "CAD"), text).toBe(`"${text}" is too small.`);
    }
    expect(at("+0.001", 25000)).toBeNull();
    expect(parseAmount("0.001", cents(0), "BHD")).toBe(1);
    for (const text of ["0", "0.00", "0.000", "0.1 + 0.2 - 0.3"]) expect(at(text), text).toBe(0);
  });
});
