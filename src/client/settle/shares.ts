/**
 * Shared spending from one plan's side: what "you" paid, and your share of it. What you owe is always your
 * share less what you paid, so the screen shows those two and never a negative "owed to you".
 */
import { cents, type Cents, formatMoney, negate } from "../../domain/money";
import { computeSettlement, FULL_BPS, type SettlementResult, type Side } from "../../domain/settlement";
import type { SettleItem, SettleView } from "../lib/settle";

export type Plan = SettleView["planA"];

export const planOf = (v: SettleView, planId: string): Plan => (v.planA.id === planId ? v.planA : v.planB);
export const otherOf = (v: SettleView, planId: string): Plan => (v.planA.id === planId ? v.planB : v.planA);

/** A part of an amount, to the cent, half away from zero. */
export function partOf(amount: number, bps: number): Cents {
  return cents(Math.sign(amount) * Math.round((Math.abs(amount) * bps) / FULL_BPS) || 0);
}

/** The plan's share of an item, in basis points, whoever paid. */
export function shareBps(item: Pick<SettleItem, "payerPlanId" | "payerShareBps">, planId: string): number {
  return item.payerPlanId === planId ? item.payerShareBps : FULL_BPS - item.payerShareBps;
}

/**
 * What an item does to what the other plan owes this one: up by their share of what this plan paid, down by
 * this plan's share of what they paid. Each is rounded by itself, so a tab's can be a cent off what's owed.
 */
export function owedFor(
  item: Pick<SettleItem, "payerPlanId" | "payerShareBps" | "sharedAmount">,
  planId: string,
): Cents {
  const mine = shareBps(item, planId);
  return item.payerPlanId === planId
    ? partOf(item.sharedAmount, FULL_BPS - mine)
    : negate(partOf(item.sharedAmount, mine));
}

/** "50%", or "33.33%". */
export const percentText = (bps: number) => `${bps / 100}%`;

/** The figures for one shared category, or for all of them. */
export interface CategoryTotals {
  paid: Cents;
  otherPaid: Cents;
  /** What the plan's own part of the spending comes to. */
  share: Cents;
  /** What the other plan owes this one; negative when this one owes. */
  owedToMe: Cents;
}

export interface TabTotals extends CategoryTotals {
  categories: (CategoryTotals & { categoryId: string })[];
}

/** A settlement's figures from one side. */
export function totalsFor(
  result: Pick<SettlementResult, "paidA" | "paidB" | "netA" | "categories">,
  side: Side,
): TabTotals {
  const from = (paidA: number, paidB: number, balanceA: number) => {
    const [paid, otherPaid, owed] = side === "A" ? [paidA, paidB, balanceA] : [paidB, paidA, -balanceA || 0];
    return { paid: cents(paid), otherPaid: cents(otherPaid), share: cents(paid - owed), owedToMe: cents(owed) };
  };
  return {
    ...from(result.paidA, result.paidB, result.netA),
    categories: result.categories.map((c) => ({ categoryId: c.categoryId, ...from(c.paidA, c.paidB, c.balanceA) })),
  };
}

export const sideOf = (v: SettleView, planId: string): Side => (planId === v.planA.id ? "A" : "B");

/** What a tab's items come to for a plan. Worked out as settling will. */
export function tabTotals(v: SettleView, items: readonly SettleItem[], planId: string): TabTotals {
  const result = computeSettlement(
    items
      .filter((i) => i.sharedCategoryId !== null)
      .map((i) => ({
        payer: sideOf(v, i.payerPlanId),
        categoryId: i.sharedCategoryId!,
        sharedAmount: cents(i.sharedAmount),
        payerShareBps: i.payerShareBps,
      })),
  );
  return totalsFor(result, sideOf(v, planId));
}

/** What the other plan would owe this one for all these items, also the ones that still need a category. */
export function owedWith(v: SettleView, items: readonly SettleItem[], planId: string): Cents {
  return tabTotals(
    v,
    items.map((i) => ({ ...i, sharedCategoryId: i.sharedCategoryId ?? "none" })),
    planId,
  ).owedToMe;
}

/** "Riley owes you $3.38", "You owe Riley $3.38", or that nothing is owed. */
export function owesText(otherName: string, owedToMe: Cents, currency: string): string {
  if (owedToMe === 0) return "You're all square";
  const amount = formatMoney(cents(Math.abs(owedToMe)), currency);
  return owedToMe > 0 ? `${otherName} owes you ${amount}` : `You owe ${otherName} ${amount}`;
}

/** What was owed at a past settlement: "Riley owed you $3.38", "You owed Riley $3.38", or "All square". */
export function owedText(otherName: string, owedToMe: Cents, currency: string): string {
  if (owedToMe === 0) return "All square";
  const amount = formatMoney(cents(Math.abs(owedToMe)), currency);
  return owedToMe > 0 ? `${otherName} owed you ${amount}` : `You owed ${otherName} ${amount}`;
}
