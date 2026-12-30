import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { owedBalance, owedText, startsInCredit } from "./owedBalance";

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

describe("which way round a card starts", () => {
  const bank = (balance: number) => ({ balance, at: null, name: "Fake bank" });

  it("follows the bank, whatever the cleared balance is", () => {
    expect(startsInCredit({ bank: bank(50_00), clearedBalance: -120_00 })).toBe(true);
    expect(startsInCredit({ bank: bank(-120_00), clearedBalance: 50_00 })).toBe(false);
    expect(startsInCredit({ bank: bank(0), clearedBalance: 50_00 })).toBe(false);
  });

  it("follows the cleared balance when no bank is linked", () => {
    expect(startsInCredit({ bank: null, clearedBalance: 50_00 })).toBe(true);
    expect(startsInCredit({ bank: null, clearedBalance: -120_00 })).toBe(false);
    expect(startsInCredit({ bank: null, clearedBalance: 0 })).toBe(false);
  });
});

it("says a card's balance in words, without a minus", () => {
  const money = (amount: number) => `$${amount / 100}`;
  expect(owedText(cents(-120_00), money)).toBe("$120 owed");
  expect(owedText(cents(50_00), money)).toBe("$50 owed to you");
  expect(owedText(cents(0), money)).toBe("$0");
});
