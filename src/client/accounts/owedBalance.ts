import { type Cents, cents, negate } from "../../domain/money";

/**
 * The balance of a card or loan in Allot's sign, from the amount typed off a statement: below zero for money owed.
 * A minus is ignored, because Allot shows what's owed with one and people copy it. An overpaid card says so with
 * `inCredit` instead.
 */
export function owedBalance(typed: Cents, inCredit: boolean): Cents {
  const amount = cents(Math.abs(typed));
  return inCredit ? amount : negate(amount);
}
