import { describe, expect, it } from "vitest";
import { matchPayees, payeeNamed } from "./payees";

const payees = ["Starbucks", "Best Buy", "Save-On-Foods", "BC Hydro", "Costco", "Costco Gas", "Burger Star"].map(
  (name) => ({ id: name, name }),
);
const names = (typed: string, limit?: number) => matchPayees(payees, typed, limit).map((p) => p.name);

describe("matchPayees", () => {
  it("puts names starting with the text first, then words, then the rest", () => {
    expect(names("st")).toEqual(["Starbucks", "Burger Star", "Best Buy", "Costco", "Costco Gas"]);
  });
  it("ignores capitals and spaces around the text, and stops at the limit", () => {
    expect(names(" COSTCO ")).toEqual(["Costco", "Costco Gas"]);
    expect(names("st", 1)).toEqual(["Starbucks"]);
  });
  it("offers nothing for an empty field", () => {
    expect(names("  ")).toEqual([]);
  });
});

describe("payeeNamed", () => {
  it("finds the whole name only", () => {
    expect(payeeNamed(payees, "costco ")?.id).toBe("Costco");
    expect(payeeNamed(payees, "cost")).toBeUndefined();
  });
});
