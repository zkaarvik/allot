/**
 * Compares Allot's numbers after an import with YNAB's own figures from the export (technical design
 * §10.5). Pure: the Worker passes what it stored; tests and scripts use `allotFigures` on a mapped plan.
 *
 * Cards work like chequing in Allot (§6.3), so "Waiting for a job" isn't YNAB's Ready to Assign. For
 * each month m, with W = waiting worked out from assignments through m only (YNAB's past months don't
 * count later ones) and N = Allot's "Needs a category":
 *
 *   W + N = Ready to Assign
 *         + Σ cards (payment category available + balance, a card in credit counting as 0)
 *         + YNAB's Uncategorized available
 *         − this month's uncategorized lines on cards
 *
 * The cards' term is what YNAB's payment categories hold beyond the debt. Uncategorized card spending is
 * already in the debt, so it comes off YNAB's Uncategorized for the month it happens in. After that YNAB
 * never takes it from Ready to Assign, while Allot takes it from next month's waiting, which the card
 * term then matches. With both real plans this holds for every month.
 */
import { type BudgetState, type CategoryMonth, type PlanData, type PlanMonth, rebuild } from "../budget";
import { type Cents, cents } from "../money";
import type { Month } from "../months";
import type { ImportAccount, MappedPlan, YnabFigures } from "./map";

/** Allot's figures after the import's rebuild. */
export interface AllotFigures {
  accounts: { accountId: string; balance: Cents; cleared: Cents }[];
  categoryMonths: Pick<CategoryMonth, "month" | "categoryId" | "assigned" | "activity" | "available">[];
  /** Every month from the plan's first, in any order. */
  planMonths: Pick<PlanMonth, "month" | "assigned" | "fundsToDate" | "uncategorisedAvailable">[];
  /** Per budget card and month: the change in its balance, and its lines with no category (not transfers between budget accounts). */
  cardMonths: { accountId: string; month: Month; change: Cents; uncategorised: Cents }[];
}

export type Difference =
  | { kind: "account"; accountId: string; field: "balance" | "cleared"; ours: Cents; ynab: Cents }
  | {
      kind: "category";
      month: Month;
      categoryId: string;
      field: "assigned" | "activity" | "available";
      ours: Cents;
      ynab: Cents;
    }
  | {
      kind: "waiting";
      month: Month;
      /** Waiting for a job plus "Needs a category". */
      ours: Cents;
      /** The same, from YNAB's figures (see above). */
      ynab: Cents;
      /** Set when it's expected: a card was in credit that month or the month before. */
      explained: "card_in_credit" | null;
    };

export interface VerifyReport {
  /** True when every difference is explained. */
  ok: boolean;
  checked: { accounts: number; categoryMonths: number; months: number };
  /** Months YNAB has figures for that Allot hasn't worked out (the comparison stops before them). */
  monthsNotChecked: Month[];
  differences: Difference[];
}

type Account = Pick<ImportAccount, "id" | "kind" | "onBudget">;

export function verifyImport(ynab: YnabFigures, accounts: readonly Account[], ours: AllotFigures): VerifyReport {
  const differences: Difference[] = [];

  // Accounts.
  const ourAccounts = new Map(ours.accounts.map((a) => [a.accountId, a]));
  for (const y of ynab.accounts) {
    const o = ourAccounts.get(y.accountId);
    const balance = o?.balance ?? cents(0);
    const cleared = o?.cleared ?? cents(0);
    if (balance !== y.balance)
      differences.push({ kind: "account", accountId: y.accountId, field: "balance", ours: balance, ynab: y.balance });
    if (cleared !== y.cleared)
      differences.push({ kind: "account", accountId: y.accountId, field: "cleared", ours: cleared, ynab: y.cleared });
  }

  // Categories, every month YNAB lists them. The engine stores a row for every category and month.
  const ourCategories = new Map(ours.categoryMonths.map((r) => [`${r.month} ${r.categoryId}`, r]));
  const planMonths = [...ours.planMonths].sort((a, b) => a.month.localeCompare(b.month));
  const lastMonth = planMonths.at(-1)?.month ?? "";
  let categoryMonths = 0;
  for (const y of ynab.categoryMonths) {
    if (y.month > lastMonth) continue;
    categoryMonths++;
    const o = ourCategories.get(`${y.month} ${y.categoryId}`);
    for (const field of ["assigned", "activity", "available"] as const) {
      const value = o?.[field] ?? cents(0);
      if (value !== y[field])
        differences.push({
          kind: "category",
          month: y.month,
          categoryId: y.categoryId,
          field,
          ours: value,
          ynab: y[field],
        });
    }
  }

  // Waiting for a job, month by month.
  const cards = new Set(accounts.filter((a) => a.onBudget && a.kind === "credit_card").map((a) => a.id));
  const cardChanges = byMonth(ours.cardMonths.filter((c) => cards.has(c.accountId)));
  const payment = new Map<Month, number>();
  for (const p of ynab.paymentCategoryMonths) payment.set(p.month, (payment.get(p.month) ?? 0) + p.available);
  const uncategorised = new Map(ynab.uncategorisedMonths.map((u) => [u.month, u.available]));
  const ynabMonths = new Map(ynab.months.map((m) => [m.month, m]));

  const cardBalance = new Map<string, number>();
  let assignedThrough = 0;
  let inCreditBefore = false;
  let months = 0;
  for (const pm of planMonths) {
    assignedThrough += pm.assigned;
    let cardLinesWithoutCategory = 0;
    for (const c of cardChanges.get(pm.month) ?? []) {
      cardBalance.set(c.accountId, (cardBalance.get(c.accountId) ?? 0) + c.change);
      cardLinesWithoutCategory += c.uncategorised;
    }
    const inCredit = [...cardBalance.values()].some((b) => b > 0);
    const y = ynabMonths.get(pm.month);
    if (y) {
      months++;
      const debt = [...cardBalance.values()].reduce((sum, b) => sum + Math.min(b, 0), 0);
      const ynabSide =
        y.toBeBudgeted +
        (payment.get(pm.month) ?? 0) +
        debt +
        (uncategorised.get(pm.month) ?? 0) -
        cardLinesWithoutCategory;
      const ourSide = pm.fundsToDate - assignedThrough + pm.uncategorisedAvailable;
      if (ourSide !== ynabSide) {
        differences.push({
          kind: "waiting",
          month: pm.month,
          ours: cents(ourSide),
          ynab: cents(ynabSide),
          explained: inCredit || inCreditBefore ? "card_in_credit" : null,
        });
      }
    }
    inCreditBefore = inCredit;
  }

  return {
    ok: differences.every((d) => d.kind === "waiting" && d.explained !== null),
    checked: { accounts: ynab.accounts.length, categoryMonths, months },
    monthsNotChecked: ynab.months.map((m) => m.month).filter((m) => m > lastMonth),
    differences,
  };
}

function byMonth<T extends { month: Month }>(rows: readonly T[]): Map<Month, T[]> {
  const map = new Map<Month, T[]>();
  for (const row of rows) {
    let list = map.get(row.month);
    if (!list) map.set(row.month, (list = []));
    list.push(row);
  }
  return map;
}

/** Tells which of a mapped plan's transactions are a side of a transfer between two budget accounts. */
function budgetTransfers(plan: MappedPlan): (t: MappedPlan["transactions"][number]) => boolean {
  const onBudget = new Set(plan.accounts.filter((a) => a.onBudget).map((a) => a.id));
  const accountOf = new Map(plan.transactions.map((t) => [t.id, t.accountId]));
  return (t) =>
    t.transferTransactionId !== null &&
    onBudget.has(t.accountId) &&
    onBudget.has(accountOf.get(t.transferTransactionId) ?? "");
}

/** The engine's input for a mapped plan, as the import's rebuild will see it once stored. */
export function planDataOf(plan: MappedPlan): PlanData {
  const transactions = new Map(plan.transactions.map((t) => [t.id, t]));
  const isBudgetTransfer = budgetTransfers(plan);
  return {
    accounts: plan.accounts.map((a) => ({ id: a.id, onBudget: a.onBudget })),
    categories: plan.categories.map((c) => ({ id: c.id, role: c.role })),
    lines: plan.lines.map((l) => {
      const t = transactions.get(l.transactionId);
      if (!t) throw new Error(`Line ${l.id} has no transaction.`);
      return {
        transactionId: t.id,
        accountId: t.accountId,
        categoryId: l.categoryId,
        month: l.month,
        amount: l.amount,
        betweenBudgetAccounts: isBudgetTransfer(t),
      };
    }),
    assignments: plan.assignments,
  };
}

/** Allot's figures for a mapped plan, worked out in memory: for tests, scripts and the import preview. */
export function allotFigures(
  plan: MappedPlan,
  state: BudgetState = rebuild(planDataOf(plan), plan.counts.lastMonth ?? ""),
): AllotFigures {
  const accounts = new Map(plan.accounts.map((a) => [a.id, { accountId: a.id, balance: 0, cleared: 0 }]));
  for (const t of plan.transactions) {
    const a = accounts.get(t.accountId);
    if (!a) continue;
    a.balance += t.amount;
    if (t.cleared !== "uncleared") a.cleared += t.amount;
  }
  const transactions = new Map(plan.transactions.map((t) => [t.id, t]));
  const isBudgetTransfer = budgetTransfers(plan);
  const cards = new Set(plan.accounts.filter((a) => a.onBudget && a.kind === "credit_card").map((a) => a.id));
  const cardMonths = new Map<string, { accountId: string; month: Month; change: number; uncategorised: number }>();
  for (const l of plan.lines) {
    const t = transactions.get(l.transactionId);
    if (!t || !cards.has(t.accountId)) continue;
    const key = `${t.accountId} ${l.month}`;
    let row = cardMonths.get(key);
    if (!row) cardMonths.set(key, (row = { accountId: t.accountId, month: l.month, change: 0, uncategorised: 0 }));
    row.change += l.amount;
    if (l.categoryId === null && !isBudgetTransfer(t)) row.uncategorised += l.amount;
  }
  return {
    accounts: [...accounts.values()].map((a) => ({
      accountId: a.accountId,
      balance: cents(a.balance),
      cleared: cents(a.cleared),
    })),
    categoryMonths: state.categoryMonths,
    planMonths: state.planMonths,
    cardMonths: [...cardMonths.values()].map((r) => ({
      ...r,
      change: cents(r.change),
      uncategorised: cents(r.uncategorised),
    })),
  };
}

/** A difference's stable key, for the note that accepts it: `account:<id>:balance`, `category:<month>:<id>:available`, `waiting:<month>`. */
export function differenceKey(d: Difference): string {
  switch (d.kind) {
    case "account":
      return `account:${d.accountId}:${d.field}`;
    case "category":
      return `category:${d.month}:${d.categoryId}:${d.field}`;
    case "waiting":
      return `waiting:${d.month}`;
  }
}

/** Differences that need a note before the import can be accepted: all but the explained ones. */
export function needsNote(d: Difference): boolean {
  return !(d.kind === "waiting" && d.explained !== null);
}
