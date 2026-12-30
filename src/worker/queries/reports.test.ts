import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { ulid } from "ulid";
import { beforeAll, describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { monthOf, monthRange } from "../../domain/months";
import { NEEDS_CATEGORY } from "../../domain/registerSearch";
import * as s from "../../db/schema";
import { createAccount } from "../services/accounts";
import { createCategory, createGroup, deleteCategory } from "../services/categories";
import { reconcile } from "../services/reconcile";
import { createScheduled, enterNow } from "../services/scheduled";
import { shareLines } from "../services/sharedItems";
import { createPair } from "../services/sharing";
import { createTransaction, createTransfer } from "../services/transactions";
import type { WriteContext } from "../services/write";
import { readsNoted } from "../test/rowsRead";
import { tripsCounted } from "../test/tripsCounted";
import { monthView } from "./month";
import { incomeRows, netWorthRows, reportLines, reportLookups, sameDaysRows, spendingRows } from "./reports";

const db = drizzle(env.DB, { schema: s });
const NOW = Date.UTC(2026, 11, 15, 21);

let ctx: WriteContext;
let chequing: string;
let visa: string;
let house: string;
let groceries: string;
let dining: string;
let income: string;
const range = { from: "2026-10-01", to: "2026-12-31" };

async function spend(accountId: string, date: string, categoryId: string, amount: number, payee = "Shop") {
  return (await createTransaction(ctx, { accountId, date, payee, lines: [{ categoryId, amount: cents(amount) }] }))
    .value;
}

beforeAll(async () => {
  const householdId = ulid();
  const planId = ulid();
  const otherPlanId = ulid();
  const user: s.User = {
    id: ulid(),
    householdId,
    email: `${ulid().toLowerCase()}@allot.test`,
    name: "Sam",
    defaultPlanId: planId,
    createdAt: NOW,
    updatedAt: NOW,
  };
  await db.batch([
    db.insert(s.households).values({ id: householdId, name: "Test household" }),
    db.insert(s.plans).values({ id: planId, householdId, name: "Sam's plan", personName: "Sam" }),
    db.insert(s.plans).values({ id: otherPlanId, householdId, name: "Riley's plan", personName: "Riley" }),
    db.insert(s.users).values(user),
  ]);
  ctx = { db, user, planId, now: NOW };
  const group = (await createGroup(ctx, { name: "Everyday" })).value;
  groceries = (await createCategory(ctx, { groupId: group.id, name: "Groceries" })).value.id;
  dining = (await createCategory(ctx, { groupId: group.id, name: "Dining out" })).value.id;
  chequing = (
    await createAccount(ctx, {
      name: "Chequing",
      kind: "chequing",
      startingBalance: cents(100_000),
      date: "2026-09-15",
    })
  ).value.id;
  visa = (
    await createAccount(ctx, { name: "Visa", kind: "credit_card", startingBalance: cents(0), date: "2026-09-15" })
  ).value.id;
  house = (
    await createAccount(ctx, {
      name: "House",
      kind: "other_asset",
      startingBalance: cents(50_000_000),
      date: "2026-09-15",
      onBudget: false,
    })
  ).value.id;
  income = (await db.query.categories.findFirst({
    where: and(eq(s.categories.planId, planId), eq(s.categories.role, "income")),
  }))!.id;

  await spend(chequing, "2026-10-05", groceries, -10_000);
  await spend(visa, "2026-11-03", groceries, -6_000);
  await spend(visa, "2026-11-20", dining, -4_000);
  await spend(visa, "2026-11-22", dining, 1_000); // a refund
  await spend(chequing, "2026-09-30", groceries, -99_999); // before the range
  await spend(chequing, "2026-10-31", income, 300_000, "Acme payroll");
  await spend(chequing, "2026-11-30", income, 300_000, "Acme payroll");
  await spend(chequing, "2026-11-12", income, 2_500, "Interest");
  await createTransfer(ctx, { fromAccountId: chequing, toAccountId: visa, amount: cents(5_000), date: "2026-11-25" });

  // Shared at 50/50 and not settled: the $60 Visa groceries and the $40 dinner.
  await createPair(db, user, { planAId: planId, planBId: otherPlanId }, NOW);
  const lines = await db.select().from(s.transactionLines).where(eq(s.transactionLines.planId, planId));
  const grocery = lines.find((l) => l.amount === -6_000)!;
  const dinner = lines.find((l) => l.amount === -4_000)!;
  await shareLines(ctx, { lineIds: [grocery.id, dinner.id] });
});

const sum = (rows: { amount: number }[]) => rows.reduce((t, r) => t + r.amount, 0);

describe("reports", () => {
  it("lists: accounts, categories, groups and the first date, in one trip to the database", async () => {
    const { counted, trips } = tripsCounted();
    const lists = await reportLookups(counted, ctx.planId);
    expect(trips).toEqual({ batches: 1, alone: 0 });
    expect(lists.accounts.map((a) => [a.name, a.onBudget])).toEqual([
      ["Chequing", true],
      ["Visa", true],
      ["House", false],
    ]);
    const everyday = lists.groups.find((g) => g.name === "Everyday")!;
    expect(lists.categories.filter((c) => c.groupId === everyday.id)).toEqual([
      { id: groceries, name: "Groceries", groupId: everyday.id, role: "spending", deleted: false },
      { id: dining, name: "Dining out", groupId: everyday.id, role: "spending", deleted: false },
    ]);
    expect(lists.firstDate).toBe("2026-09-15");
  });

  it("spending: by month and category, refunds taking it down, transfers and other dates left out", async () => {
    const rows = await spendingRows(db, ctx.planId, range);
    expect(rows.sort((a, b) => (a.month + a.categoryId < b.month + b.categoryId ? -1 : 1))).toEqual(
      [
        { month: "2026-10", categoryId: groceries, amount: 10_000 },
        { month: "2026-11", categoryId: groceries, amount: 6_000 },
        { month: "2026-11", categoryId: dining, amount: 3_000 },
      ].sort((a, b) => (a.month + a.categoryId < b.month + b.categoryId ? -1 : 1)),
    );
    expect(sum(await spendingRows(db, ctx.planId, { ...range, accountIds: [visa] }))).toBe(9_000);
  });

  it("same days: each month only as far in as the last day, with how many purchases", async () => {
    const rows = await sameDaysRows(db, ctx.planId, { from: "2026-10-01", to: "2026-12-04" });
    // October 5, November 20 and November 22 are past the 4th.
    expect(rows).toEqual([
      { month: "2026-11", categoryId: groceries, amount: 6_000, purchases: 1, settled: 0, saved: 0 },
    ]);
    // To a month's last day, whole months: October 31 counts with November 30.
    const whole = await sameDaysRows(db, ctx.planId, { from: "2026-10-01", to: "2026-11-30" });
    expect(sum(whole)).toBe(19_000);
    // A refund isn't a purchase.
    expect(whole.find((r) => r.categoryId === dining)).toMatchObject({ amount: 3_000, purchases: 1 });
    // The other half of what's shared comes off here too, only for the same days.
    expect(sum(await sameDaysRows(db, ctx.planId, { from: "2026-10-01", to: "2026-12-04", mine: true }))).toBe(3_000);
  });

  it("my share only: takes off the other plan's half of what's shared and not settled", async () => {
    const rows = await spendingRows(db, ctx.planId, { ...range, mine: true });
    // $60 and $40 shared 50/50: $30 and $20 come off.
    expect(sum(rows)).toBe(19_000 - 3_000 - 2_000);
    expect(rows.find((r) => r.categoryId === dining && r.month === "2026-11")!.amount).toBe(1_000);
  });

  it("income: by payee, without starting balances", async () => {
    const rows = await incomeRows(db, ctx.planId, range);
    expect(rows.map((r) => [r.month, r.payee, r.amount]).sort()).toEqual([
      ["2026-10", "Acme payroll", 300_000],
      ["2026-11", "Acme payroll", 300_000],
      ["2026-11", "Interest", 2_500],
    ]);
  });

  it("income: reads the income, not every line of spending", async () => {
    // Lines of nothing, so the other figures stay as they are.
    const transactionId = ulid();
    await db.insert(s.transactions).values({
      id: transactionId,
      planId: ctx.planId,
      accountId: chequing,
      date: "2026-10-06",
      amount: 0,
    });
    const ids = Array.from({ length: 300 }, () => ulid());
    for (let i = 0; i < ids.length; i += 10)
      await db.insert(s.transactionLines).values(
        ids.slice(i, i + 10).map((id) => ({
          id,
          transactionId,
          planId: ctx.planId,
          categoryId: groceries,
          amount: 0,
          month: "2026-10",
        })),
      );
    // A long range isn't narrowed to its months, so it's read in another way.
    for (const from of [range.from, "2016-01-01"]) {
      const noted = readsNoted();
      expect(sum(await incomeRows(noted.db, ctx.planId, { ...range, from }))).toBe(602_500);
      expect(noted.of("transaction_lines")).toHaveLength(1);
      expect(noted.of("transaction_lines")[0]).toBeLessThan(60);
    }
    await db.delete(s.transactionLines).where(eq(s.transactionLines.transactionId, transactionId));
    await db.delete(s.transactions).where(eq(s.transactions.id, transactionId));
  });

  it("net worth: each account's month-end balance, tracking accounts included", async () => {
    const rows = await netWorthRows(db, ctx.planId, range);
    const at = (month: string, accountId: string) =>
      rows.find((r) => r.month === month && r.accountId === accountId)?.balance;
    expect(at("2026-10", chequing)).toBe(100_000 - 99_999 - 10_000 + 300_000);
    expect(at("2026-11", visa)).toBe(-6_000 - 4_000 + 1_000 + 5_000);
    expect(at("2026-12", house)).toBe(50_000_000);
    expect(new Set(rows.map((r) => r.month))).toEqual(new Set(["2026-10", "2026-11", "2026-12"]));
  });

  it("net worth: working back from today's balance gives what adding up every transaction does", async () => {
    // One opened during the range, and money moving after it.
    const later = (
      await createAccount(ctx, { name: "Later", kind: "savings", startingBalance: cents(7_000), date: "2026-11-18" })
    ).value.id;
    await spend(later, "2026-12-20", groceries, -500);
    await spend(chequing, "2027-01-08", groceries, -1_234);
    const all = (await db.select().from(s.transactions).where(eq(s.transactions.planId, ctx.planId))).filter(
      (t) => t.deletedAt === null,
    );
    const byKey = (rows: { month: string; accountId: string; balance: number }[]) =>
      Object.fromEntries(rows.map((r) => [`${r.month}|${r.accountId}`, r.balance]));
    for (const [from, to] of [
      ["2026-10-01", "2026-12-31"],
      ["2026-11-10", "2026-11-19"],
      ["2026-11-01", "2026-11-17"],
      ["2026-08-01", "2027-02-10"],
      ["2026-12-01", "2026-12-15"],
    ] as const) {
      for (const accountIds of [undefined, [visa, later]]) {
        const expected: Record<string, number> = {};
        for (const month of monthRange(monthOf(from), monthOf(to))) {
          for (const accountId of accountIds ?? [chequing, visa, house, later]) {
            const until = all.filter((t) => t.accountId === accountId && t.date <= to && monthOf(t.date) <= month);
            if (until.length > 0) expected[`${month}|${accountId}`] = until.reduce((sum, t) => sum + t.amount, 0);
          }
        }
        expect(byKey(await netWorthRows(db, ctx.planId, { from, to, accountIds })), `${from} to ${to}`).toEqual(
          expected,
        );
      }
    }
  });

  it("what needs a category counts as spending, as on the plan, and has its own transactions", async () => {
    const days = { from: "2026-07-01", to: "2026-07-31" };
    await spend(chequing, "2026-07-03", groceries, -1_000);
    const { value: split } = await createTransaction(ctx, {
      accountId: visa,
      date: "2026-07-04",
      payee: "Corner store",
      lines: [
        { categoryId: groceries, amount: cents(-200) },
        { categoryId: null, amount: cents(-800) },
      ],
    });
    // Money in isn't spending while it has no category: it may be pay.
    await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-07-04",
      payee: "Employer",
      lines: [{ categoryId: null, amount: cents(5_000) }],
    });
    // Neither needs a category: a transfer between budget accounts, and a tracking account's own.
    await createTransfer(ctx, { fromAccountId: chequing, toAccountId: visa, amount: cents(400), date: "2026-07-05" });
    await createTransaction(ctx, {
      accountId: house,
      date: "2026-07-06",
      lines: [{ categoryId: null, amount: cents(-900) }],
    });
    const needs = { month: "2026-07", categoryId: NEEDS_CATEGORY, amount: 800 };
    expect(await spendingRows(db, ctx.planId, days)).toEqual([
      { month: "2026-07", categoryId: groceries, amount: 1_200 },
      needs,
    ]);
    const month = await monthView(db, ctx.planId, "2026-07", "2026-07");
    expect(month).toMatchObject({ uncategorised: -800, uncategorisedAvailable: 4_200 });
    expect(await sameDaysRows(db, ctx.planId, days)).toContainEqual({ ...needs, purchases: 1, settled: 0, saved: 0 });
    expect(await spendingRows(db, ctx.planId, { ...days, accountIds: [chequing] })).toHaveLength(1);
    const listed = await reportLines(db, ctx.planId, { ...days, categoryId: NEEDS_CATEGORY });
    expect(listed.lines.map((l) => [l.payee, l.amount])).toEqual([["Corner store", -800]]);
    // The other plan's half comes off before it has a category, too.
    const lines = await db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, split.id));
    await shareLines(ctx, { lineIds: [lines.find((l) => l.categoryId === null)!.id] });
    expect(await spendingRows(db, ctx.planId, { ...days, mine: true })).toContainEqual({ ...needs, amount: 400 });
  });

  it("a transfer to a tracking account with no category counts as spending that needs one", async () => {
    const days = { from: "2026-03-01", to: "2026-03-31" };
    const { groupId } = (await db.query.categories.findFirst({ where: eq(s.categories.id, groceries) }))!;
    // Only a date that's still to come can be scheduled.
    const march = { ...ctx, now: Date.UTC(2026, 2, 5, 21) };
    const { value: category } = await createCategory(march, { groupId, name: "Investing" });
    const { id: tfsa } = (
      await createAccount(ctx, { name: "TFSA", kind: "investment", startingBalance: cents(0), date: "2026-03-01" })
    ).value;
    const { value: scheduled } = await createScheduled(march, {
      accountId: chequing,
      transferAccountId: tfsa,
      frequency: "never",
      date: "2026-03-05",
      lines: [{ categoryId: category.id, amount: cents(-2_000) }],
    });
    // Nothing used it yet, so it doesn't ask for another one.
    await deleteCategory(march, category.id, {});
    await enterNow(march, scheduled.id);
    const needs = { month: "2026-03", categoryId: NEEDS_CATEGORY, amount: 2_000 };
    expect(await spendingRows(db, ctx.planId, days)).toEqual([needs]);
    expect(await sameDaysRows(db, ctx.planId, days)).toEqual([
      { ...needs, amount: 0, purchases: 0, settled: 0, saved: 2_000 },
    ]);
    const { lines } = await reportLines(db, ctx.planId, { ...days, categoryId: NEEDS_CATEGORY });
    expect(lines.map((l) => [l.transferAccount, l.amount])).toEqual([["TFSA", -2_000]]);
    expect(await monthView(db, ctx.planId, "2026-03", "2026-03")).toMatchObject({ uncategorised: -2_000 });
  });

  it("spending: one category's is its part of the whole report, my share only too", async () => {
    // With something that needs a category, half of it the other plan's.
    const days = { from: "2026-05-01", to: "2026-05-31" };
    const { value } = await createTransaction(ctx, {
      accountId: visa,
      date: "2026-05-04",
      lines: [
        { categoryId: groceries, amount: cents(-200) },
        { categoryId: null, amount: cents(-800) },
      ],
    });
    const lines = await db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, value.id));
    await shareLines(ctx, { lineIds: lines.map((l) => l.id) });
    for (const mine of [false, true]) {
      for (const dates of [range, days]) {
        const all = await spendingRows(db, ctx.planId, { ...dates, mine });
        for (const categoryId of [groceries, dining, NEEDS_CATEGORY])
          expect(await spendingRows(db, ctx.planId, { ...dates, mine, categoryId })).toEqual(
            all.filter((r) => r.categoryId === categoryId),
          );
      }
    }
  });

  // Last, as its transfers change the balances the ones above check.
  it("same days: money moved to and from savings is apart from spending, and paying a debt isn't", async () => {
    const days = { from: "2026-08-01", to: "2026-08-31" };
    const mortgage = (
      await createAccount(ctx, {
        name: "Mortgage",
        kind: "mortgage",
        startingBalance: cents(0),
        date: "2026-08-01",
        onBudget: false,
      })
    ).value.id;
    await createTransfer(ctx, {
      fromAccountId: chequing,
      toAccountId: house,
      amount: cents(7_000),
      date: "2026-08-03",
      categoryId: dining,
    });
    await createTransfer(ctx, {
      fromAccountId: house,
      toAccountId: chequing,
      amount: cents(9_000),
      date: "2026-08-04",
      categoryId: dining,
    });
    await createTransfer(ctx, {
      fromAccountId: chequing,
      toAccountId: mortgage,
      amount: cents(2_500),
      date: "2026-08-05",
      categoryId: dining,
    });
    expect(await sameDaysRows(db, ctx.planId, days)).toEqual([
      { month: "2026-08", categoryId: dining, amount: 2_500, purchases: 1, settled: 0, saved: -2_000 },
    ]);
    // The other reports count all of it, as the plan does.
    expect(sum(await spendingRows(db, ctx.planId, days))).toBe(500);
    // A row's transactions are the ones in its amount.
    const listed = async (only?: "spending" | "savings") =>
      (await reportLines(db, ctx.planId, { ...days, categoryId: dining, only })).lines.map((l) => [
        l.transferAccount,
        l.amount,
      ]);
    expect(await listed("savings")).toEqual([
      ["House", 9_000],
      ["House", -7_000],
    ]);
    expect(await listed("spending")).toEqual([["Mortgage", -2_500]]);
    expect(await listed()).toHaveLength(3);
  });

  it("income: counts what reconciling adjusts, up or down, but no starting balance, whatever its payee is called", async () => {
    const opened = Date.UTC(2026, 4, 1, 21);
    const { value: account } = await createAccount(
      { ...ctx, now: opened },
      { name: "Adjusted", kind: "chequing", startingBalance: cents(20_000), date: "2026-05-01" },
    );
    const adjust = (month: number, from: number, to: number) =>
      reconcile({ ...ctx, now: Date.UTC(2026, month - 1, 10, 21) }, account.id, {
        clearedBalance: cents(from),
        balance: cents(to),
        adjust: true,
      });
    await adjust(6, 20_000, 25_000);
    await adjust(7, 25_000, 24_680);
    const starting = and(eq(s.payees.planId, ctx.planId), eq(s.payees.name, "Starting balance"));
    await db.update(s.payees).set({ name: "Opening" }).where(starting);

    const days = { from: "2026-05-01", to: "2026-07-31", accountIds: [account.id] };
    const rows = await incomeRows(db, ctx.planId, days);
    expect(rows.map((r) => [r.month, r.payee, r.amount]).sort()).toEqual([
      ["2026-06", "Balance adjustment", 5_000],
      ["2026-07", "Balance adjustment", -320],
    ]);
    const listed = await reportLines(db, ctx.planId, { ...days, payeeId: rows[0]!.payeeId });
    expect(listed.lines.map((l) => l.amount)).toEqual([-320, 5_000]);
  });
});
