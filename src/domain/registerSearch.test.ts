import { describe, expect, it } from "vitest";
import { accentsFor, searchWords, withoutAccents } from "./registerSearch";

const amount = (text: string, currency = "CAD") => searchWords(text, currency)[0]?.amount;

describe("searchWords", () => {
  it("splits what's typed into words", () => {
    expect(searchWords("  save-on   groceries ", "CAD").map((w) => w.text)).toEqual(["save-on", "groceries"]);
    expect(searchWords("   ", "CAD")).toEqual([]);
    expect(searchWords("a b c d e f g h i j", "CAD")).toHaveLength(8);
  });

  it("reads an amount with cents exactly, whatever its sign or symbol", () => {
    for (const text of ["1250.50", "$1,250.50", "-1250.50", "−$1,250.50", "1250.5"])
      expect(amount(text)).toEqual({ from: 125050, to: 125050 });
  });

  it("reads a decimal comma as the amount fields do", () => {
    for (const text of ["1250,50", "1.250,50", "$1.250,50", "1.250,50$", "-1250,5"])
      expect(amount(text), text).toEqual({ from: 125050, to: 125050 });
    expect(amount("1,250")).toEqual({ from: 125000, to: 125099 });
    expect(amount("12,50", "JPY")).toBeNull();
  });

  it("passes over a currency symbol with a space between it and its amount", () => {
    const texts = (search: string) => searchWords(search, "CAD").map((w) => w.text);
    for (const text of ["62,18 $", "$ 62,18", "-$ 62,18", "62,18\u00a0$"]) {
      expect(texts(text), text).toEqual(["62,18"]);
      expect(amount(text), text).toEqual({ from: 6218, to: 6218 });
    }
    expect(texts("groceries 62,18 $ bakery")).toEqual(["groceries", "62,18", "bakery"]);
    expect(texts("$ store")).toEqual(["$", "store"]);
  });

  it("doesn't do sums", () => {
    for (const text of ["12+5", "12,50+5", "3*4", "(12)"]) expect(amount(text), text).toBeNull();
  });

  it("matches any cents when only the dollars are typed", () => {
    for (const text of ["42", "42.", "42,"]) expect(amount(text), text).toEqual({ from: 4200, to: 4299 });
    expect(amount("42", "JPY")).toEqual({ from: 42, to: 42 });
  });

  it("leaves words that only contain digits as text", () => {
    for (const text of ["7-eleven", "#905", "1,2,3", "12,3456", "12/18", "99999999999999999999"])
      expect(amount(text)).toBeNull();
  });
});

describe("accents", () => {
  it("come off a word, however they're encoded, and other letters stay", () => {
    expect(withoutAccents("Café")).toBe("Cafe");
    expect(withoutAccents("Cafe\u0301")).toBe("Cafe");
    expect(withoutAccents("ÉCOLE Ÿ")).toBe("ECOLE Y");
    expect(withoutAccents("Dvořák")).toBe("Dvorak");
    expect(withoutAccents("Smørrebrød ÷ ß")).toBe("Smørrebrød ÷ ß");
  });

  it("are listed for the letters of a word only", () => {
    const accents = accentsFor("NC");
    expect(accents).toContainEqual(["Ç", "c"]);
    expect(accents).toContainEqual(["ñ", "n"]);
    expect(new Set(accents.map(([, plain]) => plain))).toEqual(new Set(["c", "n"]));
    expect(accentsFor("42.17")).toEqual([]);
  });
});
