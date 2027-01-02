/**
 * A made-up budget for each development plan, dated around this month, so the screens have
 * something to show (never real data, technical design §24). Added only to a plan with no accounts.
 */
import { and, eq, inArray, isNotNull, notInArray, or } from "drizzle-orm";
import { cents } from "../domain/money";
import { addMonths, DEFAULT_TIME_ZONE, monthOf, todayIn } from "../domain/months";
import * as s from "../db/schema";
import { DEV_SEED } from "./devSeed";
import type { Db } from "./env";
import { createAccount } from "./services/accounts";
import { assign } from "./services/assign";
import { createCategory, createGroup } from "./services/categories";
import { createTransaction, createTransfer } from "./services/transactions";
import type { WriteContext } from "./services/write";

type Spend = [category: string, account: string, day: number, payee: string, dollars: number];

interface DevBudget {
  accounts: [name: string, kind: s.AccountKind, dollars: number][];
  groups: Record<string, Record<string, [lastMonth: number, thisMonth: number]>>;
  pay: [account: string, day: number, dollars: number][];
  spending: { lastMonth: Spend[]; thisMonth: Spend[] };
  cardPayments: [from: string, card: string, day: number, dollars: number][];
}

const budgets: Record<string, DevBudget> = {
  [DEV_SEED.plans[0].id]: {
    accounts: [
      ["RBC chequing", "chequing", 2400],
      ["Wealthsimple cash", "savings", 1300],
      ["Scotiabank Visa", "credit_card", -850],
      ["BMO Mastercard", "credit_card", 0],
      ["Wealthsimple TFSA", "investment", 12400],
    ],
    groups: {
      Bills: {
        Rent: [2150, 2150],
        "BC Hydro": [85, 85],
        Internet: [80, 80],
        Phone: [65, 65],
        "Car insurance": [180, 180],
      },
      Everyday: { Groceries: [650, 700], "Dining out": [250, 250], Transit: [120, 120], Household: [100, 100] },
      Later: { Gifts: [150, 300], Vacation: [300, 300], "Emergency fund": [400, 400], "Car maintenance": [100, 100] },
    },
    pay: [
      ["RBC chequing", -27, 3240],
      ["RBC chequing", 1, 3240],
    ],
    spending: {
      lastMonth: [
        ["Rent", "RBC chequing", 1, "Brightside Property Management", 2150],
        ["Groceries", "Scotiabank Visa", 6, "Save-On-Foods", 288.4],
        ["Groceries", "RBC chequing", 20, "Costco", 301.77],
        ["Dining out", "BMO Mastercard", 14, "Earls Kitchen", 84.6],
        ["Phone", "Scotiabank Visa", 9, "Fido", 65],
        ["Internet", "RBC chequing", 11, "Novus", 80],
        ["BC Hydro", "Scotiabank Visa", 18, "BC Hydro", 58.9],
        ["Transit", "Scotiabank Visa", 3, "Compass", 112],
        ["Gifts", "BMO Mastercard", 22, "Indigo", 64.99],
      ],
      thisMonth: [
        ["Rent", "RBC chequing", 1, "Brightside Property Management", 2150],
        ["Groceries", "Scotiabank Visa", 4, "Save-On-Foods", 412.3],
        ["Groceries", "RBC chequing", 9, "Costco", 326.12],
        ["Dining out", "BMO Mastercard", 7, "Earls Kitchen", 96.4],
        ["Dining out", "Scotiabank Visa", 11, "Meat & Bread", 89.8],
        ["BC Hydro", "Scotiabank Visa", 12, "BC Hydro", 62.18],
        ["Internet", "RBC chequing", 10, "Novus", 80],
        ["Phone", "Scotiabank Visa", 9, "Fido", 65],
        ["Transit", "Scotiabank Visa", 2, "Compass", 98.5],
        ["Household", "BMO Mastercard", 5, "Canadian Tire", 34.99],
        ["Gifts", "BMO Mastercard", 8, "Indigo", 212.3],
      ],
    },
    cardPayments: [
      ["RBC chequing", "Scotiabank Visa", -15, 850],
      ["RBC chequing", "BMO Mastercard", -10, 149.59],
    ],
  },
  [DEV_SEED.plans[1].id]: {
    accounts: [
      ["Vancity chequing", "chequing", 1800],
      ["Vancity savings", "savings", 900],
      ["BMO Mastercard", "credit_card", 0],
    ],
    groups: {
      Bills: { Rent: [1150, 1150], "Phone and internet": [95, 95] },
      Everyday: { Groceries: [400, 400], Coffee: [60, 60], Climbing: [85, 85] },
      Later: { Travel: [250, 250], "Rainy day": [300, 300] },
    },
    pay: [["Vancity chequing", -20, 2800]],
    spending: {
      lastMonth: [
        ["Rent", "Vancity chequing", 1, "Brightside Property Management", 1150],
        ["Groceries", "BMO Mastercard", 12, "Whole Foods", 214.65],
        ["Coffee", "BMO Mastercard", 15, "49th Parallel", 38.5],
      ],
      thisMonth: [
        ["Rent", "Vancity chequing", 1, "Brightside Property Management", 1150],
        ["Groceries", "BMO Mastercard", 3, "Whole Foods", 188.2],
        ["Coffee", "BMO Mastercard", 6, "49th Parallel", 71.25],
        ["Climbing", "Vancity chequing", 2, "Hive Climbing", 85],
      ],
    },
    cardPayments: [["Vancity chequing", "BMO Mastercard", -8, 253.15]],
  },
};

/** A date in this month (day 1 or later), or last month (a day of 0 or less counts back from the 1st). */
function dated(thisMonth: string, day: number): string {
  if (day >= 1) return `${thisMonth}-${String(day).padStart(2, "0")}`;
  const last = addMonths(thisMonth, -1);
  return `${last}-${String(31 + day).padStart(2, "0")}`.replace(/-(29|30|31)$/, "-28");
}

const toCents = (dollars: number) => cents(Math.round(dollars * 100));

export async function seedDevBudgets(db: Db) {
  const today = todayIn(DEFAULT_TIME_ZONE, Date.now());
  const thisMonth = monthOf(today);
  const lastMonth = addMonths(thisMonth, -1);

  for (const plan of DEV_SEED.plans) {
    const existing = await db.query.accounts.findFirst({ where: eq(s.accounts.planId, plan.id) });
    if (existing) continue;
    const budget = budgets[plan.id];
    const user = await db.query.users.findFirst({ where: eq(s.users.defaultPlanId, plan.id) });
    if (!budget || !user) continue;
    const ctx: WriteContext = { db, user, planId: plan.id };

    const accounts = new Map<string, string>();
    for (const [name, kind, dollars] of budget.accounts) {
      const { value } = await createAccount(ctx, {
        name,
        kind,
        startingBalance: toCents(dollars),
        date: `${lastMonth}-01`,
      });
      accounts.set(name, value.id);
    }
    const income = await db.query.categories.findFirst({
      where: and(eq(s.categories.planId, plan.id), eq(s.categories.role, "income")),
    });

    const categories = new Map<string, string>();
    for (const [groupName, members] of Object.entries(budget.groups)) {
      const group = (await createGroup(ctx, { name: groupName })).value;
      for (const [name, [lastAmount, thisAmount]] of Object.entries(members)) {
        const id = (await createCategory(ctx, { groupId: group.id, name })).value.id;
        categories.set(name, id);
        await assign(ctx, { categoryId: id, month: lastMonth, amount: toCents(lastAmount) });
        await assign(ctx, { categoryId: id, month: thisMonth, amount: toCents(thisAmount) });
      }
    }

    for (const [account, day, dollars] of budget.pay) {
      const date = dated(thisMonth, day);
      if (date > today) continue;
      await createTransaction(ctx, {
        accountId: accounts.get(account) as string,
        date,
        payee: "Payroll deposit",
        cleared: "cleared",
        lines: [{ categoryId: income?.id ?? null, amount: toCents(dollars) }],
      });
    }
    const spend = (month: string, [category, account, day, payee, dollars]: Spend) =>
      createTransaction(ctx, {
        accountId: accounts.get(account) as string,
        date: `${month}-${String(day).padStart(2, "0")}`,
        payee,
        cleared: month === lastMonth ? "cleared" : "uncleared",
        lines: [{ categoryId: categories.get(category) as string, amount: toCents(-dollars) }],
      });
    for (const item of budget.spending.lastMonth) await spend(lastMonth, item);
    for (const item of budget.spending.thisMonth) if (dated(thisMonth, item[2]) <= today) await spend(thisMonth, item);
    for (const [from, card, day, dollars] of budget.cardPayments) {
      await createTransfer(ctx, {
        fromAccountId: accounts.get(from) as string,
        toAccountId: accounts.get(card) as string,
        amount: toCents(dollars),
        date: dated(thisMonth, day),
      });
    }
  }
}

/** Removes the development plans' budgets and what they share, so `seedDevBudgets` can add them again from scratch. */
export async function resetDevBudgets(db: Db) {
  const ids = DEV_SEED.plans.map((p) => p.id);
  const accountIds = db.select({ id: s.accounts.id }).from(s.accounts).where(inArray(s.accounts.planId, ids));
  const connectionIds = db
    .select({ id: s.connections.id })
    .from(s.connections)
    .where(inArray(s.connections.planId, ids));
  const pairIds = db
    .select({ id: s.sharingPairs.id })
    .from(s.sharingPairs)
    .where(or(inArray(s.sharingPairs.planAId, ids), inArray(s.sharingPairs.planBId, ids)));
  const tabIds = db.select({ id: s.tabs.id }).from(s.tabs).where(inArray(s.tabs.sharingPairId, pairIds));
  const settlementIds = db
    .select({ id: s.settlements.id })
    .from(s.settlements)
    .where(inArray(s.settlements.tabId, tabIds));
  // Children first, so foreign keys never point at a removed row.
  await db.batch([
    db.delete(s.idempotencyKeys).where(
      inArray(
        s.idempotencyKeys.userId,
        DEV_SEED.users.map((u) => u.id),
      ),
    ),
    db.delete(s.activityLog).where(inArray(s.activityLog.planId, ids)),
    db.delete(s.ynabImports).where(inArray(s.ynabImports.planId, ids)),
    db.delete(s.ynabUploads).where(inArray(s.ynabUploads.planId, ids)),
    db.delete(s.planRevisions).where(inArray(s.planRevisions.planId, ids)),
    db.delete(s.planMonths).where(inArray(s.planMonths.planId, ids)),
    db.delete(s.categoryMonths).where(inArray(s.categoryMonths.planId, ids)),
    db.delete(s.assignments).where(inArray(s.assignments.planId, ids)),
    db.delete(s.monthNotes).where(inArray(s.monthNotes.planId, ids)),
    db.delete(s.scheduledTransactionLines).where(inArray(s.scheduledTransactionLines.planId, ids)),
    db.delete(s.scheduledTransactions).where(inArray(s.scheduledTransactions.planId, ids)),
    db.delete(s.settlementLegs).where(inArray(s.settlementLegs.settlementId, settlementIds)),
    db.delete(s.settlements).where(inArray(s.settlements.tabId, tabIds)),
    db.delete(s.sharedItems).where(inArray(s.sharedItems.sharingPairId, pairIds)),
    db.delete(s.tabs).where(inArray(s.tabs.sharingPairId, pairIds)),
    db.delete(s.sharingPairs).where(or(inArray(s.sharingPairs.planAId, ids), inArray(s.sharingPairs.planBId, ids))),
    db.delete(s.sharedCategoryMappings).where(inArray(s.sharedCategoryMappings.planId, ids)),
    // The household's shared categories, apart from any that another of its plans still uses.
    db
      .delete(s.sharedCategories)
      .where(
        and(
          eq(s.sharedCategories.householdId, DEV_SEED.household.id),
          notInArray(
            s.sharedCategories.id,
            db.select({ id: s.sharedCategoryMappings.sharedCategoryId }).from(s.sharedCategoryMappings),
          ),
          notInArray(
            s.sharedCategories.id,
            db
              .select({ id: s.sharedItems.sharedCategoryId })
              .from(s.sharedItems)
              .where(isNotNull(s.sharedItems.sharedCategoryId)),
          ),
        ),
      ),
    db.update(s.plans).set({ settlementAccountId: null }).where(inArray(s.plans.id, ids)),
    db.delete(s.transactionLines).where(inArray(s.transactionLines.planId, ids)),
    db.update(s.transactions).set({ transferTransactionId: null }).where(inArray(s.transactions.planId, ids)),
    db.delete(s.transactions).where(inArray(s.transactions.planId, ids)),
    db.delete(s.accountSources).where(inArray(s.accountSources.accountId, accountIds)),
    db.delete(s.connectionAccounts).where(inArray(s.connectionAccounts.connectionId, connectionIds)),
    db.delete(s.connections).where(inArray(s.connections.planId, ids)),
    db.delete(s.payeeNames).where(inArray(s.payeeNames.planId, ids)),
    db.delete(s.payees).where(inArray(s.payees.planId, ids)),
    db.delete(s.categories).where(inArray(s.categories.planId, ids)),
    db.delete(s.categoryGroups).where(inArray(s.categoryGroups.planId, ids)),
    db.delete(s.accounts).where(inArray(s.accounts.planId, ids)),
  ]);
}
