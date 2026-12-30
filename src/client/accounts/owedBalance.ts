import { type Cents, cents, negate } from "../../domain/money";
import type { ReconcileView } from "../lib/reconcile";

/**
 * The balance of a card or loan in Allot's sign, from the amount typed off a statement: below zero for money owed.
 * A minus is ignored, because Allot shows what's owed with one elsewhere and people copy it. An overpaid card says so
 * with `inCredit` instead.
 */
export function owedBalance(typed: Cents, inCredit: boolean): Cents {
  const amount = cents(Math.abs(typed));
  return inCredit ? amount : negate(amount);
}

/** Whether a card or loan starts as overpaid: what the bank says, or the cleared balance when no bank is linked. */
export function startsInCredit(view: Pick<ReconcileView, "bank" | "clearedBalance">): boolean {
  return (view.bank?.balance ?? view.clearedBalance) > 0;
}

/** A card's or loan's balance in words, so there's no minus to copy: "$120.00 owed", or "$50.00 owed to you". */
export function owedText(balance: Cents, money: (amount: Cents) => string): string {
  if (balance === 0) return money(balance);
  return `${money(cents(Math.abs(balance)))} ${balance < 0 ? "owed" : "owed to you"}`;
}
