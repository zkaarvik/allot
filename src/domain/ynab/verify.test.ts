import { describe, expect, it } from "vitest";
import { type Cents, cents } from "../money";
import type { Month } from "../months";
import type { MappedPlan, YnabFigures } from "./map";
import { type AllotFigures, allotFigures, verifyImport } from "./verify";

// Made-up plans: a chequing account and a Visa, both in the budget, and one spending category.
const accounts = [
  { id: "chq", kind: "chequing" as const, onBudget: true },
  { id: "visa", kind: "credit_card" as const, onBudget: true },
];

interface MonthCase {
  month: Month;
  /** Allot: money in so far, less overspending taken, and what was assigned this month. */
  fundsToDate: number;
  assigned: number;
  needsCategory?: number;
  /** Visa: the change in its balance this month, and its lines with no category. */
  visa?: number;
  visaUncategorised?: number;
  /** YNAB: Ready to Assign, the Visa payment category, and its Uncategorized category. */
  rta: number;
  payment?: number;
  ynabUncategorised?: number;
}

function figures(months: MonthCase[]): { ynab: YnabFigures; ours: AllotFigures } {
  const c = (n: number | undefined): Cents => cents(n ?? 0);
  return {
    ynab: {
      accounts: [],
      categoryMonths: [],
      paymentCategoryMonths: months.map((m) => ({
        month: m.month,
        name: "Visa",
        assigned: c(0),
        activity: c(0),
        available: c(m.payment),
      })),
      uncategorisedMonths: months.map((m) => ({ month: m.month, activity: c(0), available: c(m.ynabUncategorised) })),
      months: months.map((m) => ({
        month: m.month,
        income: c(0),
        assigned: c(m.assigned),
        activity: c(0),
        toBeBudgeted: c(m.rta),
      })),
    },
    ours: {
      accounts: [],
      categoryMonths: [],
      planMonths: months.map((m) => ({
        month: m.month,
        fundsToDate: c(m.fundsToDate),
        assigned: c(m.assigned),
        uncategorisedAvailable: c(m.needsCategory),
      })),
      cardMonths: months.map((m) => ({
        accountId: "visa",
        month: m.month,
        change: c(m.visa),
        uncategorised: c(m.visaUncategorised),
      })),
    },
  };
}

function verify(months: MonthCase[]) {
  const { ynab, ours } = figures(months);
  return verifyImport(ynab, accounts, ours);
}

describe("verifyImport: Waiting for a job", () => {
  it("matches YNAB when the card's spending is covered by its payment category", () => {
    const report = verify([
      // $1,000 in, $300 assigned, $100 of it spent on the Visa: YNAB moves $100 to the payment category.
      { month: "2026-10", fundsToDate: 100000, assigned: 30000, visa: -10000, rta: 70000, payment: 10000 },
      // The card is paid from chequing.
      { month: "2026-11", fundsToDate: 100000, assigned: 0, visa: 10000, rta: 70000, payment: 0 },
    ]);
    expect(report).toMatchObject({ ok: true, differences: [], checked: { months: 2 } });
  });

  it("counts what a payment category holds beyond the card's debt as waiting for a job", () => {
    // YNAB's payment category holds $130 for a $100 debt: Allot has the $30 waiting for a job.
    const report = verify([
      { month: "2026-10", fundsToDate: 103000, assigned: 30000, visa: -10000, rta: 70000, payment: 13000 },
    ]);
    expect(report.differences).toEqual([]);
  });

  it("uses only assignments through each month, as YNAB's past months do", () => {
    const report = verify([
      { month: "2026-10", fundsToDate: 100000, assigned: 30000, rta: 70000 },
      { month: "2026-11", fundsToDate: 100000, assigned: 20000, rta: 50000 },
    ]);
    expect(report.differences).toEqual([]);
  });

  it("explains a difference in a month a card was in credit and the month after, but not later", () => {
    const report = verify([
      { month: "2026-10", fundsToDate: 100000, assigned: 0, visa: 5000, rta: 95000 },
      { month: "2026-11", fundsToDate: 100000, assigned: 0, visa: -5000, rta: 95000 },
      { month: "2026-12", fundsToDate: 100000, assigned: 0, rta: 95000 },
    ]);
    expect(report.differences.map((d) => (d.kind === "waiting" ? [d.month, d.explained] : [d.kind]))).toEqual([
      ["2026-10", "card_in_credit"],
      ["2026-11", "card_in_credit"],
      ["2026-12", null],
    ]);
    expect(report.ok).toBe(false);
  });

  it("allows for card spending with no category, which YNAB never takes from Ready to Assign", () => {
    const report = verify([
      // $64.20 on the Visa with no category: Allot holds it in "Needs a category"; YNAB's debt includes it.
      {
        month: "2026-12",
        fundsToDate: 50000,
        assigned: 50000,
        needsCategory: -6420,
        visa: -6420,
        visaUncategorised: -6420,
        rta: 0,
        ynabUncategorised: -6420,
      },
      // At month end Allot takes it from waiting for a job. YNAB leaves Ready to Assign alone, and the debt stays unfunded.
      { month: "2027-01", fundsToDate: 43580, assigned: 0, rta: 0 },
    ]);
    expect(report.differences).toEqual([]);
  });

  it("allows for cash spending with no category, which both take from next month", () => {
    const report = verify([
      {
        month: "2026-10",
        fundsToDate: 100000,
        assigned: 30000,
        needsCategory: -2000,
        rta: 70000,
        ynabUncategorised: -2000,
      },
      { month: "2026-11", fundsToDate: 98000, assigned: 0, rta: 68000 },
    ]);
    expect(report.differences).toEqual([]);
  });

  it("checks only the months Allot has worked out", () => {
    const { ynab, ours } = figures([{ month: "2026-10", fundsToDate: 0, assigned: 0, rta: 0 }]);
    ynab.months.push({
      month: "2026-11",
      income: cents(0),
      assigned: cents(0),
      activity: cents(0),
      toBeBudgeted: cents(500),
    });
    const report = verifyImport(ynab, accounts, ours);
    expect(report).toMatchObject({ ok: true, monthsNotChecked: ["2026-11"], checked: { months: 1 } });
  });
});

describe("verifyImport: accounts and categories", () => {
  it("lists each account and category figure that differs, with both values", () => {
    const { ynab, ours } = figures([{ month: "2026-10", fundsToDate: 0, assigned: 0, rta: 0 }]);
    ynab.accounts = [{ accountId: "chq", balance: cents(1000), cleared: cents(900) }];
    ours.accounts = [{ accountId: "chq", balance: cents(1000), cleared: cents(1000) }];
    ynab.categoryMonths = [
      { month: "2026-10", categoryId: "groceries", assigned: cents(500), activity: cents(-200), available: cents(300) },
      { month: "2026-10", categoryId: "dining", assigned: cents(0), activity: cents(0), available: cents(50) },
    ];
    ours.categoryMonths = [
      { month: "2026-10", categoryId: "groceries", assigned: cents(500), activity: cents(-200), available: cents(300) },
    ];
    const report = verifyImport(ynab, accounts, ours);
    expect(report.ok).toBe(false);
    expect(report.checked).toEqual({ accounts: 1, categoryMonths: 2, months: 1 });
    expect(report.differences).toEqual([
      { kind: "account", accountId: "chq", field: "cleared", ours: 1000, ynab: 900 },
      { kind: "category", month: "2026-10", categoryId: "dining", field: "available", ours: 0, ynab: 50 },
    ]);
  });
});

describe("allotFigures", () => {
  it("works out balances, cleared balances and each card's month from the mapped rows", () => {
    const plan = {
      accounts: [
        { id: "chq", kind: "chequing", onBudget: true },
        { id: "visa", kind: "credit_card", onBudget: true },
        { id: "tfsa", kind: "investment", onBudget: false },
      ],
      categories: [
        { id: "income", role: "income" },
        { id: "groceries", role: "spending" },
      ],
      transactions: [
        { id: "t1", accountId: "chq", amount: 100000, cleared: "reconciled", transferTransactionId: null },
        { id: "t2", accountId: "visa", amount: -4000, cleared: "uncleared", transferTransactionId: null },
        { id: "t3", accountId: "visa", amount: -1500, cleared: "cleared", transferTransactionId: null },
        { id: "t4", accountId: "chq", amount: -3000, cleared: "cleared", transferTransactionId: "t5" },
        { id: "t5", accountId: "visa", amount: 3000, cleared: "cleared", transferTransactionId: "t4" },
        { id: "t6", accountId: "visa", amount: -700, cleared: "cleared", transferTransactionId: "t7" },
        { id: "t7", accountId: "tfsa", amount: 700, cleared: "cleared", transferTransactionId: "t6" },
      ],
      lines: [
        { id: "l1", transactionId: "t1", categoryId: "income", amount: 100000, month: "2026-10" },
        { id: "l2", transactionId: "t2", categoryId: "groceries", amount: -4000, month: "2026-10" },
        { id: "l3", transactionId: "t3", categoryId: null, amount: -1500, month: "2026-10" },
        { id: "l4", transactionId: "t4", categoryId: null, amount: -3000, month: "2026-11" },
        { id: "l5", transactionId: "t5", categoryId: null, amount: 3000, month: "2026-11" },
        { id: "l6", transactionId: "t6", categoryId: null, amount: -700, month: "2026-11" },
        { id: "l7", transactionId: "t7", categoryId: null, amount: 700, month: "2026-11" },
      ],
      assignments: [{ month: "2026-10", categoryId: "groceries", amount: 5000 }],
      counts: { lastMonth: "2026-11" },
    } as unknown as MappedPlan;
    const f = allotFigures(plan);
    expect(f.accounts).toEqual([
      { accountId: "chq", balance: 97000, cleared: 97000 },
      { accountId: "visa", balance: -3200, cleared: 800 },
      { accountId: "tfsa", balance: 700, cleared: 700 },
    ]);
    expect(f.cardMonths).toEqual([
      { accountId: "visa", month: "2026-10", change: -5500, uncategorised: -1500 },
      { accountId: "visa", month: "2026-11", change: 2300, uncategorised: -700 },
    ]);
    expect(f.planMonths.map((m) => [m.month, m.uncategorisedAvailable])).toEqual([
      ["2026-10", -1500],
      ["2026-11", -700],
    ]);
  });
});
