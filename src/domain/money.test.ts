import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  amountText,
  cents,
  formatMoney,
  fromDecimal,
  isPlanCurrency,
  MINUS,
  minorUnits,
  negate,
  planCurrencies,
} from "./money";

describe("cents", () => {
  it("rejects fractions of a cent", () => {
    expect(() => cents(12.5)).toThrow("whole number of cents");
  });
});

describe("negate", () => {
  it("changes an amount's sign", () => {
    expect(negate(cents(1250))).toBe(-1250);
    expect(negate(cents(-1250))).toBe(1250);
  });

  it("never gives negative zero", () => {
    expect(negate(cents(0))).toBe(0);
  });
});

describe("formatMoney", () => {
  it.each([
    [0, "$0.00"],
    [5, "$0.05"],
    [41200, "$412.00"],
    [123456, "$1,234.56"],
    [1190884, "$11,908.84"],
    [-3842, `${MINUS}$38.42`],
    [-128455, `${MINUS}$1,284.55`],
  ])("formats %i cents as %s", (amount, text) => {
    expect(formatMoney(cents(amount), "CAD")).toBe(text);
  });

  it("adds a plus sign only when asked, and never to zero", () => {
    expect(formatMoney(cents(150000), "CAD", { sign: "always" })).toBe("+$1,500.00");
    expect(formatMoney(cents(0), "CAD", { sign: "always" })).toBe("$0.00");
    expect(formatMoney(cents(-1899), "CAD", { sign: "always" })).toBe(`${MINUS}$18.99`);
  });

  it("never writes negative zero", () => {
    expect(formatMoney(cents(-0), "CAD")).toBe("$0.00");
  });

  it("round-trips every amount through its digits", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: -1e12, max: 1e12 }), (amount) => {
        const text = formatMoney(cents(amount), "CAD");
        const digits = Number(text.replace(/[^0-9]/g, ""));
        expect(text.startsWith(MINUS)).toBe(amount < 0);
        expect(digits).toBe(Math.abs(amount));
      }),
    );
  });
});

describe("other currencies", () => {
  it.each([
    ["USD", 123456, "$1,234.56"],
    ["EUR", -3842, `${MINUS}€38.42`],
    ["GBP", 5, "£0.05"],
    ["JPY", 1234567, "¥1,234,567"],
    ["JPY", -5, `${MINUS}¥5`],
    ["BHD", 1234567, "BHD\u00a01,234.567"],
  ])("formats %s %i as %s", (currency, amount, text) => {
    expect(formatMoney(cents(amount), currency)).toBe(text);
  });

  it("knows each currency's minor unit, from ISO 4217", () => {
    expect([
      minorUnits("CAD"),
      minorUnits("USD"),
      minorUnits("JPY"),
      minorUnits("KRW"),
      minorUnits("BHD"),
      minorUnits("CLF"),
    ]).toEqual([2, 2, 0, 0, 3, 4]);
  });

  it("writes an amount as plain digits for a field", () => {
    expect(amountText(cents(123456), "CAD")).toBe("1234.56");
    expect(amountText(cents(-5), "CAD")).toBe("-0.05");
    expect(amountText(cents(1234), "JPY")).toBe("1234");
    expect(amountText(cents(7), "BHD")).toBe("0.007");
  });

  it("reads a decimal amount in the currency's minor unit", () => {
    expect(fromDecimal(12.34, "CAD")).toBe(1234);
    expect(fromDecimal(-2500.1, "USD")).toBe(-250010);
    expect(fromDecimal(1234, "JPY")).toBe(1234);
    expect(fromDecimal(1234.5, "JPY")).toBe(1235);
    expect(fromDecimal(1.234, "BHD")).toBe(1234);
    expect(fromDecimal(Number.NaN, "CAD")).toBeNull();
  });

  it("takes ISO 4217 codes a plan can be kept in, and nothing else", () => {
    expect(["CAD", "USD", "JPY", "EUR", "BHD"].every(isPlanCurrency)).toBe(true);
    expect(["cad", "ABC", "XAU", "XXX", "XTS", "CA"].some(isPlanCurrency)).toBe(false);
  });

  it("offers only currencies in use, and still takes a retired one from an old YNAB plan", () => {
    const offered = planCurrencies();
    expect(offered).toEqual(expect.arrayContaining(["CAD", "USD", "EUR", "SLE", "XCG", "ZWG"]));
    expect(offered.every(isPlanCurrency)).toBe(true);
    for (const retired of ["ANG", "BGN", "CUC", "HRK", "SLL", "ZWL"]) {
      expect(offered, retired).not.toContain(retired);
      expect(isPlanCurrency(retired), retired).toBe(true);
    }
    expect(offered).not.toContain("XAU");
  });
});
