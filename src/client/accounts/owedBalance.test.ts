import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { owedBalance } from "./owedBalance";

describe("the balance of a card, from what's typed", () => {
  it("is money owed, with or without the minus Allot shows", () => {
    expect(owedBalance(cents(130_00), false)).toBe(-130_00);
    expect(owedBalance(cents(-130_00), false)).toBe(-130_00);
  });

  it("is money the bank owes when the card is in credit", () => {
    expect(owedBalance(cents(50_00), true)).toBe(50_00);
    expect(owedBalance(cents(-50_00), true)).toBe(50_00);
  });

  it("is plain 0 when nothing is owed", () => {
    expect(owedBalance(cents(0), false)).toBe(0);
    expect(owedBalance(cents(0), true)).toBe(0);
  });
});
