/**
 * What a settlement's receipt says (product plan §6.4): the totals to send to the other person. It's read by
 * both, so it names each of them and never says "you", and it has only shared categories, never a plan's own
 * categories or accounts. Pure; `drawReceipt.ts` draws it.
 */
import { dayLabel } from "../../domain/dates";
import { cents, formatMoney, negate } from "../../domain/money";
import type { SettlementResult } from "../../domain/settlement";
import { type CategoryTotals, totalsFor } from "./shares";

export interface ReceiptLine {
  label: string;
  /** Smaller lines under it: who paid what, and what the share of it comes to. */
  details: string[];
  amount: string;
}

export interface Receipt {
  tabName: string;
  settledOn: string;
  /** "Spending from Nov 19 to Dec 5": the first and last dates on the tab. */
  spending: string | null;
  /** "Riley pays Sam", with the amount, or "All square" with none. */
  headline: string;
  amount: string | null;
  /** Over the amounts: whose debt they are. */
  owes: string;
  lines: ReceiptLine[];
  /** Left out with only one category, which would say the same. */
  total: ReceiptLine | null;
}

interface ReceiptInput {
  tabName: string;
  /** `YYYY-MM-DD`, where the household is. */
  date: string;
  spending: { from: string; to: string } | null;
  result: SettlementResult;
  personA: string;
  personB: string;
  sharedName: ReadonlyMap<string, string>;
  currency: string;
}

/** The dates with a year only where it isn't the year of settling, which the receipt says. */
function spendingText({ from, to }: { from: string; to: string }, date: string): string {
  return from === to
    ? `Spending on ${dayLabel(from, date)}`
    : `Spending from ${dayLabel(from, date)} to ${dayLabel(to, date)}`;
}

export function receiptOf({
  tabName,
  date,
  spending,
  result,
  personA,
  personB,
  sharedName,
  currency,
}: ReceiptInput): Receipt {
  const { transfer } = result;
  // The figures are from the side of whoever pays, so what they pay is their share less what they paid.
  const side = transfer?.from ?? "B";
  const [payer, payee] = side === "A" ? [personA, personB] : [personB, personA];
  const totals = totalsFor(result, side);
  const money = (amount: number) => formatMoney(cents(amount), currency);

  const line = (label: string, t: CategoryTotals, last: boolean): ReceiptLine => {
    const paid = [
      { name: payee, amount: t.otherPaid },
      { name: payer, amount: t.paid },
    ].filter((p) => p.amount !== 0);
    return {
      label,
      details: [
        ...(paid.length > 0 ? [paid.map((p) => `${p.name} paid ${money(p.amount)}`).join(", ")] : []),
        ...(last ? [`${payer}'s share is ${money(t.share)}`] : []),
      ],
      amount: money(negate(t.owedToMe)),
    };
  };

  const one = totals.categories.length === 1;
  return {
    tabName,
    settledOn: `Settled ${dayLabel(date, date)}, ${date.slice(0, 4)}`,
    spending: spending && spendingText(spending, date),
    headline: transfer ? `${payer} pays ${payee}` : "All square",
    amount: transfer ? money(transfer.amount) : null,
    owes: `${payer} owes`,
    lines: totals.categories.map((c) => line(sharedName.get(c.categoryId) ?? "A shared category", c, one)),
    total: one ? null : line("Total", totals, true),
  };
}

/** The receipt in words, for a screen reader. */
export const receiptText = (r: Receipt): string =>
  [
    `${r.tabName}. ${r.settledOn}.${r.spending ? ` ${r.spending}.` : ""}`,
    `${r.headline}${r.amount ? ` ${r.amount}` : ""}.`,
    ...[...r.lines, ...(r.total ? [r.total] : [])].map(
      (l) => `${l.label}: ${r.owes} ${l.amount}. ${l.details.join(". ")}.`,
    ),
  ].join(" ");
