import { env } from "cloudflare:workers";
import { and, eq, sql, sum } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { monthRange } from "../../domain/months";
import * as s from "../../db/schema";
import { readsNoted } from "../test/rowsRead";
import { createAccount, updateAccount } from "./accounts";
import { assign, assignMany, moveMoney } from "./assign";
import { bulkEdit } from "./bulk";
import {
  createCategories,
  createCategory,
  createGroup,
  deleteCategory,
  deleteGroup,
  orderCategories,
  updateCategory,
  updateGroup,
} from "./categories";
import { reconcile } from "./reconcile";
import {
  createTransaction,
  createTransfer,
  deleteTransaction,
  setCleared,
  type TransactionInput,
  updateTransaction,
  updateTransfer,
} from "./transactions";
import { rebuildStatements } from "./totals";
import { createScheduled, enterNow } from "./scheduled";
import { createSharedCategories, setMappings } from "./sharing";
import { redoActivity, undoActivity } from "./undo";
import { runWrite, type WriteContext } from "./write";

const db = drizzle(env.DB, { schema: s });

/** 1 p.m. on Dec 13, 2026 in Vancouver. */
const NOW = Date.UTC(2026, 11, 13, 21);
const DECEMBER = "2026-12";

/** A fresh household, plan and user for each test (made-up data). */
async function setup() {
  const householdId = ulid();
  const planId = ulid();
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
    db.insert(s.users).values(user),
  ]);
  const ctx: WriteContext = { db, user, planId, now: NOW };

  const group = (await createGroup(ctx, { name: "Everyday" })).value;
  const category = async (name: string) => (await createCategory(ctx, { groupId: group.id, name })).value.id;
  const chequing = (
    await createAccount(ctx, {
      name: "RBC chequing",
      kind: "chequing",
      startingBalance: cents(300000),
      date: "2026-10-01",
    })
  ).value.id;
  const visa = (
    await createAccount(ctx, {
      name: "Scotiabank Visa",
      kind: "credit_card",
      startingBalance: cents(0),
      date: "2026-10-01",
    })
  ).value.id;
  const groceries = await category("Groceries");
  const dining = await category("Dining out");
  return { ctx, planId, user, chequing, visa, groceries, dining };
}

/** Available per category id, and Waiting for a job, as stored for a month. */
async function stored(planId: string, month: string) {
  const rows = await db
    .select()
    .from(s.categoryMonths)
    .where(and(eq(s.categoryMonths.planId, planId), eq(s.categoryMonths.month, month)));
  const [planMonth] = await db
    .select()
    .from(s.planMonths)
    .where(and(eq(s.planMonths.planId, planId), eq(s.planMonths.month, month)));
  const [assigned] = await db
    .select({ total: sum(s.assignments.amount) })
    .from(s.assignments)
    .where(eq(s.assignments.planId, planId));
  const available = (categoryId: string) => rows.find((r) => r.categoryId === categoryId)?.available ?? 0;
  return {
    available,
    waiting: (planMonth?.fundsToDate ?? 0) - Number(assigned?.total ?? 0),
    needsCategory: planMonth?.uncategorisedAvailable ?? 0,
    rows,
  };
}

/** The stored totals equal a rebuild from scratch. */
async function expectConsistent(planId: string) {
  expect(await rebuildStatements(db, planId, DECEMBER)).toHaveLength(0);
}

describe("accounts", () => {
  it("takes a card's starting debt from Waiting for a job, like an overdrawn chequing account", async () => {
    const { ctx, planId } = await setup();
    await createAccount(ctx, { name: "BMO Mastercard", kind: "credit_card", startingBalance: cents(-64210) });
    expect(await db.query.categoryGroups.findMany({ where: eq(s.categoryGroups.planId, planId) })).toHaveLength(2);
    expect((await stored(planId, DECEMBER)).waiting).toBe(300000 - 64210);
    await expectConsistent(planId);
  });

  it("refuses to add a transaction to a closed account, naming it", async () => {
    const { ctx, visa, groceries } = await setup();
    await updateAccount(ctx, visa, { closed: true });
    await expect(
      createTransaction(ctx, {
        accountId: visa,
        date: "2026-12-10",
        lines: [{ categoryId: groceries, amount: cents(-500) }],
      }),
    ).rejects.toThrow("Scotiabank Visa is closed");
  });
});

describe("assigning and spending", () => {
  it("refuses a split with a line in another plan's category or a deleted one", async () => {
    const { ctx, chequing, groceries, dining } = await setup();
    const elsewhere = await setup();
    await deleteCategory(ctx, dining, {});
    for (const categoryId of [elsewhere.groceries, dining]) {
      await expect(
        createTransaction(ctx, {
          accountId: chequing,
          date: "2026-12-10",
          lines: [
            { categoryId: groceries, amount: cents(-1000) },
            { categoryId, amount: cents(-1000) },
          ],
        }),
      ).rejects.toMatchObject({ status: 404, code: "category_not_found" });
    }
  });

  it("covers overspending by moving money between categories", async () => {
    const { ctx, planId, chequing, groceries, dining } = await setup();
    await assign(ctx, { categoryId: groceries, month: DECEMBER, amount: cents(70000) });
    await assign(ctx, { categoryId: dining, month: DECEMBER, amount: cents(25000) });
    await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-12-11",
      payee: "Save-On-Foods",
      lines: [{ categoryId: groceries, amount: cents(-73842) }],
    });
    expect((await stored(planId, DECEMBER)).available(groceries)).toBe(-3842);
    await moveMoney(ctx, { fromCategoryId: dining, toCategoryId: groceries, month: DECEMBER, amount: cents(3842) });
    const december = await stored(planId, DECEMBER);
    expect(december.available(groceries)).toBe(0);
    expect(december.available(dining)).toBe(21158);
    await expectConsistent(planId);
  });

  it("ripples a change to an earlier month forward", async () => {
    const { ctx, planId, chequing, groceries } = await setup();
    await assign(ctx, { categoryId: groceries, month: "2026-10", amount: cents(50000) });
    const { value } = await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-10-20",
      lines: [{ categoryId: groceries, amount: cents(-10000) }],
    });
    expect((await stored(planId, DECEMBER)).available(groceries)).toBe(40000);
    await updateTransaction(ctx, value.id, {
      accountId: chequing,
      date: "2026-10-20",
      lines: [{ categoryId: groceries, amount: cents(-30000) }],
    });
    expect((await stored(planId, DECEMBER)).available(groceries)).toBe(20000);
    await expectConsistent(planId);
  });

  it("takes what's left in Needs a category at month end from next month's Waiting for a job", async () => {
    const { ctx, planId, chequing } = await setup();
    await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-11-10",
      payee: "Netflix",
      lines: [{ categoryId: null, amount: cents(-1899) }],
    });
    expect((await stored(planId, "2026-11")).needsCategory).toBe(-1899);
    const december = await stored(planId, DECEMBER);
    expect(december.needsCategory).toBe(0);
    expect(december.waiting).toBe(298101);
    await expectConsistent(planId);
  });
});

describe("transfers", () => {
  it("changes nothing in the plan when paying a card", async () => {
    const { ctx, planId, chequing, visa, dining } = await setup();
    await assign(ctx, { categoryId: dining, month: DECEMBER, amount: cents(25000) });
    await createTransaction(ctx, {
      accountId: visa,
      date: "2026-12-12",
      lines: [{ categoryId: dining, amount: cents(-9640) }],
    });
    await createTransfer(ctx, { fromAccountId: chequing, toAccountId: visa, amount: cents(9640), date: "2026-12-13" });
    const december = await stored(planId, DECEMBER);
    expect(december.available(dining)).toBe(15360);
    expect(december.waiting).toBe(275000);
    await expectConsistent(planId);
  });

  it("needs a category for a transfer to a tracking account", async () => {
    const { ctx, planId, chequing, groceries } = await setup();
    const tfsa = (
      await createAccount(ctx, { name: "Wealthsimple TFSA", kind: "investment", startingBalance: cents(0) })
    ).value.id;
    await expect(
      createTransfer(ctx, { fromAccountId: chequing, toAccountId: tfsa, amount: cents(50000), date: "2026-12-01" }),
    ).rejects.toThrow("Wealthsimple TFSA counts in the plan, so choose a category");
    await createTransfer(ctx, {
      fromAccountId: chequing,
      toAccountId: tfsa,
      amount: cents(50000),
      date: "2026-12-01",
      categoryId: groceries,
    });
    expect((await stored(planId, DECEMBER)).available(groceries)).toBe(-50000);
    await expectConsistent(planId);
  });

  it("keeps a transfer's split, on its budget side, when something else changes", async () => {
    const { ctx, planId, chequing, groceries, dining } = await setup();
    const tfsa = (await createAccount(ctx, { name: "TFSA", kind: "investment", startingBalance: cents(0) })).value.id;
    const { value } = await createTransfer(ctx, {
      fromAccountId: chequing,
      toAccountId: tfsa,
      amount: cents(4000),
      date: "2026-12-01",
      lines: [
        { categoryId: groceries, amount: cents(-1500) },
        { categoryId: dining, amount: cents(-2500), memo: "June" },
      ],
    });
    const linesOf = (id: string) =>
      db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, id));
    const before = await linesOf(value.from.id);
    const lines = before.map((l) => ({ id: l.id, categoryId: l.categoryId, amount: cents(l.amount), memo: l.memo }));
    const change = { amount: cents(4000), date: "2026-12-02", memo: "Savings" };

    // From either side.
    await updateTransfer(ctx, value.to.id, { ...change, lines });
    expect(await linesOf(value.from.id)).toEqual(before);
    expect(await linesOf(value.to.id)).toMatchObject([{ categoryId: null, amount: 4000 }]);
    const december = await stored(planId, DECEMBER);
    expect([december.available(groceries), december.available(dining)]).toEqual([-1500, -2500]);

    await expect(updateTransfer(ctx, value.from.id, { ...change, amount: cents(5000), lines })).rejects.toMatchObject({
      code: "lines_total",
    });
    const uncategorized = lines.map((l) => ({ ...l, categoryId: null }));
    await expect(updateTransfer(ctx, value.from.id, { ...change, lines: uncategorized })).rejects.toMatchObject({
      code: "category_required",
    });

    const { activityId } = await updateTransfer(ctx, value.from.id, { ...change, categoryId: dining });
    expect(await linesOf(value.from.id)).toMatchObject([{ categoryId: dining, amount: -4000 }]);
    await expectConsistent(planId);
    await undoActivity(ctx, activityId);
    expect(await linesOf(value.from.id)).toHaveLength(2);
    await expectConsistent(planId);
  });

  it("deletes both sides of a transfer", async () => {
    const { ctx, planId, chequing, visa } = await setup();
    const { value } = await createTransfer(ctx, {
      fromAccountId: chequing,
      toAccountId: visa,
      amount: cents(10000),
      date: "2026-12-13",
    });
    await deleteTransaction(ctx, value.to.id);
    const sides = await db.select().from(s.transactions).where(eq(s.transactions.planId, planId));
    expect(sides.filter((t) => t.transferTransactionId).every((t) => t.deletedAt !== null)).toBe(true);
    expect((await stored(planId, DECEMBER)).waiting).toBe(300000);
    await expectConsistent(planId);
  });
});

describe("a transfer to a tracking account that has no category", () => {
  it("counts in Needs a category until it gets one, through edits, deleting and undoing", async () => {
    const { ctx, planId, chequing, groceries } = await setup();
    const { groupId } = (await db.query.categories.findFirst({ where: eq(s.categories.id, groceries) }))!;
    const { value: investing } = await createCategory(ctx, { groupId, name: "Investing" });
    const { value: tfsa } = await createAccount(ctx, { name: "TFSA", kind: "investment", startingBalance: cents(0) });
    const { value: scheduled } = await createScheduled(ctx, {
      accountId: chequing,
      transferAccountId: tfsa.id,
      frequency: "never",
      date: "2026-12-13",
      lines: [{ categoryId: investing.id, amount: cents(-20000) }],
    });
    // Nothing has used the category yet, so it doesn't ask for another one.
    await deleteCategory(ctx, investing.id, {});
    await enterNow(ctx, scheduled.id);
    const [side] = await db
      .select()
      .from(s.transactions)
      .where(and(eq(s.transactions.accountId, chequing), eq(s.transactions.amount, -20000)));
    const needs = async (month = DECEMBER) => {
      await expectConsistent(planId);
      const row = await db.query.planMonths.findFirst({
        where: and(eq(s.planMonths.planId, planId), eq(s.planMonths.month, month)),
      });
      return [row?.uncategorised, row?.uncategorisedCount];
    };
    expect(await needs()).toEqual([-20000, 1]);
    // One side on its own, then a change that adds up the lines it doesn't touch.
    await setCleared(ctx, side!.id, true);
    await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-12-05",
      lines: [{ categoryId: null, amount: cents(-500) }],
    });
    expect(await needs()).toEqual([-20500, 2]);

    // To a month before, still without a category, it comes out of the next one's Waiting for a job.
    await db.update(s.transactions).set({ date: "2026-11-20" }).where(eq(s.transactions.id, side!.id));
    await db.update(s.transactionLines).set({ month: "2026-11" }).where(eq(s.transactionLines.transactionId, side!.id));
    await db.batch((await rebuildStatements(db, planId, DECEMBER)) as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
    expect(await needs("2026-11")).toEqual([-20000, 1]);
    expect((await stored(planId, DECEMBER)).waiting).toBe(280000);

    const given = await updateTransfer(ctx, side!.id, {
      amount: cents(30000),
      date: "2026-12-02",
      categoryId: groceries,
    });
    expect([await needs("2026-11"), await needs()]).toEqual([
      [0, 0],
      [-500, 1],
    ]);
    await undoActivity(ctx, given.activityId);
    expect(await needs("2026-11")).toEqual([-20000, 1]);
    const deleted = await deleteTransaction(ctx, side!.id);
    expect(await needs("2026-11")).toEqual([0, 0]);
    await undoActivity(ctx, deleted.activityId);
    // Only its line changes here, not the transaction.
    await bulkEdit(ctx, { transactionIds: [side!.id], change: { kind: "categorise", categoryId: groceries } });
    expect(await needs("2026-11")).toEqual([0, 0]);
    expect((await stored(planId, DECEMBER)).waiting).toBe(280000);
  });
});

describe("saving a form over a change made while it was open", () => {
  /** A $8.00 purchase, and what a form opened on it holds. */
  async function opened() {
    const made = await setup();
    const { ctx, chequing, groceries } = made;
    const input: TransactionInput = {
      accountId: chequing,
      date: "2026-12-10",
      payee: "Corner shop",
      memo: null,
      cleared: "uncleared",
      lines: [{ categoryId: groceries, amount: cents(-800) }],
    };
    const { id } = (await createTransaction(ctx, input)).value;
    const linesOf = () => db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, id));
    const line = { id: (await linesOf())[0]!.id, categoryId: groceries, amount: cents(-800) };
    const form: TransactionInput = { ...input, lines: [line] };
    const saved = async () => ({
      ...(await db.query.transactions.findFirst({ where: eq(s.transactions.id, id) }))!,
      lines: await linesOf(),
    });
    return { ...made, id, form, line, saved };
  }

  it("keeps the other change when the form changed something else", async () => {
    const { ctx, planId, id, form, line, saved, visa, dining } = await opened();
    await updateTransaction(ctx, id, {
      ...form,
      accountId: visa,
      date: "2026-12-09",
      payee: "Corner store",
      cleared: "cleared",
      lines: [{ ...line, categoryId: dining, amount: cents(-1250) }],
    });
    const { summary } = await updateTransaction(ctx, id, { ...form, memo: "Snacks", opened: form });
    // Only what this change did, not what the form still showed.
    expect(summary).toMatch(/^Changed the memo of −\$12\.50 at Corner store in /);

    const after = await saved();
    expect(after).toMatchObject({
      accountId: visa,
      date: "2026-12-09",
      memo: "Snacks",
      cleared: "cleared",
      amount: -1250,
      lines: [{ id: line.id, categoryId: dining, amount: -1250 }],
    });
    const payee = await db.query.payees.findFirst({ where: eq(s.payees.id, after.payeeId!) });
    expect(payee?.name).toBe("Corner store");
    await expectConsistent(planId);
  });

  it("puts a new category and a new amount together", async () => {
    const { ctx, planId, id, form, line, saved, dining } = await opened();
    await updateTransaction(ctx, id, { ...form, lines: [{ ...line, amount: cents(-1250) }] });
    await updateTransaction(ctx, id, { ...form, lines: [{ ...line, categoryId: dining }], opened: form });
    expect(await saved()).toMatchObject({ amount: -1250, lines: [{ categoryId: dining, amount: -1250 }] });
    await expectConsistent(planId);
  });

  it("refuses when both changed the same thing, naming it, and changes nothing", async () => {
    const { ctx, id, form, line, saved } = await opened();
    await updateTransaction(ctx, id, { ...form, memo: "Theirs", lines: [{ ...line, amount: cents(-1250) }] });
    const mine = { ...form, date: "2026-12-08", memo: "Mine", lines: [{ ...line, amount: cents(-900) }], opened: form };
    await expect(updateTransaction(ctx, id, mine)).rejects.toMatchObject({
      status: 409,
      code: "changed_meanwhile",
      message:
        "This transaction's memo and amount changed after you opened it. Close the transaction and open it again to see what changed.",
    });
    expect(await saved()).toMatchObject({ date: "2026-12-10", memo: "Theirs", amount: -1250 });
  });

  it("saves the same change made in both", async () => {
    const { ctx, id, form, line, saved } = await opened();
    const change = { ...form, lines: [{ ...line, amount: cents(-1250) }] };
    await updateTransaction(ctx, id, change);
    await updateTransaction(ctx, id, { ...change, memo: "Snacks", opened: form });
    expect(await saved()).toMatchObject({ amount: -1250, memo: "Snacks" });
  });

  it("keeps or refuses a split's lines together", async () => {
    const { ctx, planId, id, form, line, saved, dining } = await opened();
    const split = [
      { ...line, amount: cents(-500) },
      { categoryId: dining, amount: cents(-300), memo: "Coffee" },
    ];
    await updateTransaction(ctx, id, { ...form, lines: split });
    await updateTransaction(ctx, id, { ...form, memo: "Snacks", opened: form });
    const after = await saved();
    expect(after).toMatchObject({ amount: -800, memo: "Snacks" });
    expect(after.lines.map((l) => [l.amount, l.memo]).sort()).toEqual([
      [-300, "Coffee"],
      [-500, null],
    ]);
    await expect(
      updateTransaction(ctx, id, { ...form, lines: [{ ...line, amount: cents(-900) }], opened: form }),
    ).rejects.toThrow("This transaction's split changed");
    await expectConsistent(planId);
  });

  it("keeps the reconciled mark made meanwhile", async () => {
    const { ctx, id, form, saved } = await opened();
    await db.update(s.transactions).set({ cleared: "reconciled" }).where(eq(s.transactions.id, id));
    await updateTransaction(ctx, id, { ...form, memo: "Snacks", opened: form });
    expect(await saved()).toMatchObject({ cleared: "reconciled", memo: "Snacks" });
  });

  it("does the same for a transfer, from either side", async () => {
    const { ctx, planId, chequing, groceries, dining } = await setup();
    const tfsa = (await createAccount(ctx, { name: "TFSA", kind: "investment", startingBalance: cents(0) })).value.id;
    const form = { amount: cents(5000), date: "2026-12-10", memo: null, categoryId: groceries };
    const { from, to } = (await createTransfer(ctx, { ...form, fromAccountId: chequing, toAccountId: tfsa })).value;
    const theirs = await updateTransfer(ctx, from.id, { ...form, amount: cents(6000), categoryId: dining });
    expect(theirs.summary).toMatch(/^Changed the category and amount of a transfer of \$60\.00 from .* to TFSA$/);
    const mine = await updateTransfer(ctx, to.id, { ...form, memo: "December", opened: form });
    expect(mine.summary).toMatch(/^Changed the memo of a transfer of \$60\.00 /);
    const sides = await db.query.transactions.findMany({ where: eq(s.transactions.memo, "December") });
    expect(
      sides
        .filter((t) => t.planId === planId)
        .map((t) => t.amount)
        .sort((a, b) => a - b),
    ).toEqual([-6000, 6000]);
    expect((await stored(planId, DECEMBER)).available(dining)).toBe(-6000);
    await expect(updateTransfer(ctx, to.id, { ...form, amount: cents(7000), opened: form })).rejects.toThrow(
      "This transfer's amount changed",
    );
    await expectConsistent(planId);
  });

  it("keeps or refuses a transfer's split together with its amount", async () => {
    const { ctx, planId, chequing, groceries, dining } = await setup();
    const tfsa = (await createAccount(ctx, { name: "TFSA", kind: "investment", startingBalance: cents(0) })).value.id;
    const details = { date: "2026-12-10", memo: null };
    const form = { ...details, amount: cents(4000), categoryId: groceries };
    const { from, to } = (await createTransfer(ctx, { ...form, fromAccountId: chequing, toAccountId: tfsa })).value;
    const linesOf = async () =>
      (await db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, from.id)))
        .map(({ id, categoryId, amount, memo }) => ({ id, categoryId, amount: cents(amount), memo }))
        .sort((a, b) => a.amount - b.amount);
    const lines = [
      { categoryId: dining, amount: cents(-3500), memo: "June" },
      { categoryId: groceries, amount: cents(-1500) },
    ];

    // Split, and a new amount, by someone else while a form with one category was open.
    await updateTransfer(ctx, from.id, { ...details, amount: cents(5000), lines });
    const split = await linesOf();
    expect(split).toMatchObject(lines);
    await updateTransfer(ctx, to.id, { ...form, memo: "Savings", opened: form });
    expect(await linesOf()).toEqual(split);
    await expect(updateTransfer(ctx, to.id, { ...form, categoryId: dining, opened: form })).rejects.toThrow(
      "This transfer's split changed",
    );

    // The other way: one line changed by someone else while a form with the split was open.
    const splitForm = { date: "2026-12-10", memo: "Savings", amount: cents(5000), lines: split };
    const theirs = [{ ...split[0]!, amount: cents(-4000) }, split[1]!];
    await updateTransfer(ctx, from.id, { ...splitForm, amount: cents(5500), lines: theirs });
    await updateTransfer(ctx, from.id, { ...splitForm, date: "2026-12-11", opened: splitForm });
    expect(await linesOf()).toEqual(theirs);
    const mine = { ...splitForm, amount: cents(6000), lines: [split[0]!, { ...split[1]!, amount: cents(-2500) }] };
    await expect(updateTransfer(ctx, from.id, { ...mine, opened: splitForm })).rejects.toMatchObject({
      code: "changed_meanwhile",
    });
    expect(await linesOf()).toEqual(theirs);

    // No longer split.
    await updateTransfer(ctx, from.id, { ...details, amount: cents(5500), categoryId: groceries });
    await updateTransfer(ctx, to.id, { ...splitForm, date: "2026-12-12", opened: splitForm });
    expect(await linesOf()).toMatchObject([{ categoryId: groceries, amount: -5500 }]);
    await expectConsistent(planId);
  });
});

describe("undo", () => {
  it("puts back a deleted transaction and its totals", async () => {
    const { ctx, planId, chequing, groceries } = await setup();
    const { value } = await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-12-11",
      lines: [{ categoryId: groceries, amount: cents(-8417) }],
    });
    const deletion = await deleteTransaction(ctx, value.id);
    expect((await stored(planId, DECEMBER)).available(groceries)).toBe(0);
    await undoActivity({ db, user: ctx.user, now: NOW }, deletion.activityId);
    expect((await stored(planId, DECEMBER)).available(groceries)).toBe(-8417);
    const entry = await db.query.activityLog.findFirst({ where: eq(s.activityLog.id, deletion.activityId) });
    expect(entry?.undoneBy).not.toBeNull();
    await expectConsistent(planId);
  });

  it("undoes an edit, replacing the new lines with the old ones", async () => {
    const { ctx, planId, chequing, groceries, dining } = await setup();
    const { value } = await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-12-11",
      lines: [{ categoryId: groceries, amount: cents(-8417) }],
    });
    const edit = await updateTransaction(ctx, value.id, {
      accountId: chequing,
      date: "2026-12-11",
      lines: [{ categoryId: dining, amount: cents(-8417) }],
    });
    await undoActivity({ db, user: ctx.user, now: NOW }, edit.activityId);
    const december = await stored(planId, DECEMBER);
    expect(december.available(groceries)).toBe(-8417);
    expect(december.available(dining)).toBe(0);
    await expectConsistent(planId);
  });

  it("refuses to undo when the same transaction changed afterwards", async () => {
    const { ctx, chequing, groceries } = await setup();
    const { value, activityId } = await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-12-11",
      lines: [{ categoryId: groceries, amount: cents(-8417) }],
    });
    await updateTransaction({ ...ctx, now: NOW + 1000 }, value.id, {
      accountId: chequing,
      date: "2026-12-11",
      lines: [{ categoryId: groceries, amount: cents(-9000) }],
    });
    await expect(undoActivity({ db, user: ctx.user, now: NOW + 2000 }, activityId)).rejects.toThrow(
      "changed afterwards",
    );
  });

  it("steps back through several changes to the same thing", async () => {
    const { ctx, planId, chequing, groceries } = await setup();
    const line = (amount: number) => ({
      accountId: chequing,
      date: "2026-12-11",
      lines: [{ categoryId: groceries, amount: cents(amount) }],
    });
    const made = await createTransaction(ctx, line(-1000));
    const edit = await updateTransaction({ ...ctx, now: NOW + 1000 }, made.value.id, line(-2000));
    const cleared = await setCleared({ ...ctx, now: NOW + 2000 }, made.value.id, true);
    const gone = await deleteTransaction({ ...ctx, now: NOW + 3000 }, made.value.id);
    const balances: number[] = [];
    for (const [i, change] of [gone, cleared, edit, made].entries()) {
      await undoActivity({ db, user: ctx.user, now: NOW + 4000 + i }, change.activityId);
      balances.push((await stored(planId, DECEMBER)).available(groceries));
    }
    expect(balances).toEqual([-2000, -2000, -1000, 0]);
    await expectConsistent(planId);
  });

  it("refuses to undo the same change twice", async () => {
    const { ctx, chequing, groceries } = await setup();
    const { activityId } = await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-12-11",
      lines: [{ categoryId: groceries, amount: cents(-100) }],
    });
    await undoActivity({ db, user: ctx.user, now: NOW }, activityId);
    await expect(undoActivity({ db, user: ctx.user, now: NOW }, activityId)).rejects.toThrow("already been undone");
  });
});

describe("redo", () => {
  const line = (accountId: string, categoryId: string, amount: number) => ({
    accountId,
    date: "2026-12-11",
    lines: [{ categoryId, amount: cents(amount) }],
  });

  it("steps back and forward through several changes, as often as wanted", async () => {
    const { ctx, planId, chequing, groceries, dining } = await setup();
    const made = await createTransaction(ctx, { ...line(chequing, groceries, -1000), payee: "Costco" });
    const edit = await updateTransaction({ ...ctx, now: NOW + 1000 }, made.value.id, line(chequing, dining, -2000));
    const budget = await assign(
      { ...ctx, now: NOW + 2000 },
      { categoryId: dining, month: DECEMBER, amount: cents(5000) },
    );
    const gone = await deleteTransaction({ ...ctx, now: NOW + 3000 }, made.value.id);
    const all = [made, edit, budget, gone];
    const available = async () => {
      const december = await stored(planId, DECEMBER);
      return [december.available(groceries), december.available(dining)];
    };
    const steps = [
      [0, 0],
      [-1000, 0],
      [0, -2000],
      [0, 3000],
      [0, 5000],
    ];
    let now = NOW + 4000;
    for (let round = 0; round < 2; round++) {
      for (let i = all.length - 1; i >= 0; i--) {
        await undoActivity({ db, user: ctx.user, now: now++ }, all[i]!.activityId);
        expect(await available()).toEqual(steps[i]);
      }
      for (const [i, change] of all.entries()) {
        const redone = await redoActivity({ db, user: ctx.user, now: now++ }, change.activityId);
        expect(redone).toMatchObject({ action: "redo", summary: `Redid "${change.summary}"`, undoable: false });
        expect(await available()).toEqual(steps[i + 1]);
      }
      await expectConsistent(planId);
    }
  });

  it("marks the change as made again, and its undo as undone", async () => {
    const { ctx, chequing, groceries } = await setup();
    const { activityId } = await createTransaction(ctx, line(chequing, groceries, -100));
    const undo = await undoActivity(ctx, activityId);
    const redo = await redoActivity(ctx, activityId);
    const undoneBy = async (id: string) =>
      (await db.query.activityLog.findFirst({ where: eq(s.activityLog.id, id) }))?.undoneBy;
    expect(await undoneBy(activityId)).toBeNull();
    expect(await undoneBy(undo.activityId)).toBe(redo.activityId);
    await expect(redoActivity(ctx, activityId)).rejects.toMatchObject({ code: "not_undone" });
  });

  it("refuses when the same transaction changed since the undo", async () => {
    const { ctx, planId, chequing, groceries } = await setup();
    const { value } = await createTransaction(ctx, line(chequing, groceries, -1000));
    const edit = await updateTransaction({ ...ctx, now: NOW + 1000 }, value.id, line(chequing, groceries, -2000));
    await undoActivity({ ...ctx, now: NOW + 2000 }, edit.activityId);
    await updateTransaction({ ...ctx, now: NOW + 3000 }, value.id, line(chequing, groceries, -3000));
    await expect(redoActivity({ ...ctx, now: NOW + 4000 }, edit.activityId)).rejects.toMatchObject({
      code: "redo_conflict",
    });
    expect((await stored(planId, DECEMBER)).available(groceries)).toBe(-3000);
  });

  it("refuses when a payee it added has been added again since", async () => {
    const { ctx, chequing, groceries } = await setup();
    const costco = { ...line(chequing, groceries, -1000), payee: "Costco" };
    const { activityId } = await createTransaction(ctx, costco);
    await undoActivity({ ...ctx, now: NOW + 1000 }, activityId);
    await createTransaction({ ...ctx, now: NOW + 2000 }, costco);
    await expect(redoActivity({ ...ctx, now: NOW + 3000 }, activityId)).rejects.toMatchObject({
      code: "redo_conflict",
    });
  });

  it("refuses to put money in a category that has been deleted since", async () => {
    const { ctx, chequing, dining } = await setup();
    const { activityId } = await createTransaction(ctx, line(chequing, dining, -1000));
    await undoActivity({ ...ctx, now: NOW + 1000 }, activityId);
    await deleteCategory({ ...ctx, now: NOW + 2000 }, dining, {});
    await expect(redoActivity({ ...ctx, now: NOW + 3000 }, activityId)).rejects.toMatchObject({
      code: "redo_conflict",
    });
  });

  it("refuses a reconciliation, saying what to do instead", async () => {
    const { ctx, chequing } = await setup();
    const { activityId } = await reconcile(ctx, chequing, {
      balance: cents(300000),
      clearedBalance: cents(300000),
    });
    await undoActivity({ ...ctx, now: NOW + 1000 }, activityId);
    await expect(redoActivity({ ...ctx, now: NOW + 2000 }, activityId)).rejects.toThrow("Reconcile the account again");
  });
});

describe("safety", () => {
  it("clears one side of a transfer, and undoes it", async () => {
    const { ctx, chequing, visa } = await setup();
    const { value } = await createTransfer(ctx, {
      fromAccountId: chequing,
      toAccountId: visa,
      amount: cents(5000),
      date: "2026-12-05",
    });
    const result = await setCleared(ctx, value.from.id, true);
    expect(result.summary).toBe("Marked a transfer of $50.00 in RBC chequing as cleared");
    const sides = await db.select().from(s.transactions).where(eq(s.transactions.transferTransactionId, value.to.id));
    expect(sides[0]?.cleared).toBe("cleared");
    expect((await db.query.transactions.findFirst({ where: eq(s.transactions.id, value.to.id) }))?.cleared).toBe(
      "uncleared",
    );
    await undoActivity(ctx, result.activityId);
    expect((await db.query.transactions.findFirst({ where: eq(s.transactions.id, value.from.id) }))?.cleared).toBe(
      "uncleared",
    );
  });

  it("changes and deletes a reconciled transaction like any other", async () => {
    const { ctx, planId, chequing } = await setup();
    const [starting] = await db
      .select()
      .from(s.transactions)
      .where(and(eq(s.transactions.planId, planId), eq(s.transactions.accountId, chequing)));
    await db
      .update(s.transactions)
      .set({ cleared: "reconciled" })
      .where(eq(s.transactions.id, starting?.id as string));
    const now = () => db.query.transactions.findFirst({ where: eq(s.transactions.id, starting?.id as string) });
    await setCleared(ctx, starting?.id as string, true);
    expect((await now())?.cleared).toBe("reconciled");
    const { activityId } = await setCleared(ctx, starting?.id as string, false);
    expect((await now())?.cleared).toBe("uncleared");
    await undoActivity(ctx, activityId);
    expect((await now())?.cleared).toBe("reconciled");
    await deleteTransaction(ctx, starting?.id as string);
    expect((await now())?.deletedAt).not.toBeNull();
  });

  it("retries when another write claims the plan's revision first", async () => {
    const { ctx, planId } = await setup();
    let attempts = 0;
    await runWrite(ctx, async () => {
      attempts++;
      if (attempts === 1) {
        // Another writer gets in between this write's read and its batch.
        const [{ revision } = { revision: 0 }] = await db
          .select({ revision: s.planRevisions.revision })
          .from(s.planRevisions)
          .where(eq(s.planRevisions.planId, planId));
        await db.insert(s.planRevisions).values({ planId, revision: revision + 1, createdAt: NOW });
      }
      return { value: null, changes: [], action: "test", summary: "Test write" };
    });
    expect(attempts).toBe(2);
  });

  it("refuses writes to another household's plan", async () => {
    const mine = await setup();
    const theirs = await setup();
    await expect(
      assign(
        { ...mine.ctx, planId: theirs.planId },
        { categoryId: theirs.groceries, month: DECEMBER, amount: cents(100) },
      ),
    ).rejects.toThrow("doesn't exist in your household");
  });
});

describe("names already taken", () => {
  it("refuses a second category with the same name in a group, however it would get there", async () => {
    const { ctx, groceries, dining } = await setup();
    const { groupId } = (await db.query.categories.findFirst({ where: eq(s.categories.id, groceries) }))!;
    const later = (await createGroup(ctx, { name: "Later" })).value.id;
    const taken = "There's already a category called Groceries in Everyday. Choose another name.";

    await expect(createCategory(ctx, { groupId, name: " groceries " })).rejects.toThrow(taken);
    await expect(updateCategory(ctx, dining, { name: "Groceries" })).rejects.toThrow(taken);
    const other = (await createCategory(ctx, { groupId: later, name: "Groceries" })).value.id;
    await expect(updateCategory(ctx, other, { groupId })).rejects.toThrow(taken);
    // Its own name, with other capitals.
    expect((await updateCategory(ctx, groceries, { name: "GROCERIES" })).value.name).toBe("GROCERIES");
  });

  it("says when the one with the name is hidden, and lets a deleted one's name be used again", async () => {
    const { ctx, dining } = await setup();
    const { groupId } = (await db.query.categories.findFirst({ where: eq(s.categories.id, dining) }))!;
    await updateCategory(ctx, dining, { hidden: true });
    await expect(createCategory(ctx, { groupId, name: "Dining out" })).rejects.toThrow(
      "There's already a hidden category called Dining out in Everyday. Show Dining out again, or choose another name.",
    );
    await deleteCategory(ctx, dining, {});
    await expect(createCategory(ctx, { groupId, name: "Dining out" })).resolves.toBeTruthy();
  });

  it("refuses a second group or account with the same name in a plan, a closed account's too", async () => {
    const { ctx, visa } = await setup();
    const later = (await createGroup(ctx, { name: "Later" })).value.id;
    const group = "There's already a group called Everyday. Choose another name.";
    await expect(createGroup(ctx, { name: "everyday" })).rejects.toThrow(group);
    await expect(updateGroup(ctx, later, { name: "Everyday" })).rejects.toThrow(group);

    const cash = { kind: "cash", startingBalance: cents(0) } as const;
    const added = (await createAccount(ctx, { ...cash, name: "Cash" })).value.id;
    await expect(updateAccount(ctx, added, { name: "RBC chequing" })).rejects.toThrow(
      "There's already an account called RBC chequing. Choose another name.",
    );
    await updateAccount(ctx, visa, { closed: true });
    await expect(createAccount(ctx, { ...cash, name: "Scotiabank Visa" })).rejects.toThrow(
      "There's already a closed account called Scotiabank Visa. Reopen Scotiabank Visa, or choose another name.",
    );
  });

  it("refuses names repeated in groups added together, and lets two groups swap theirs", async () => {
    const { ctx } = await setup();
    await expect(createCategories(ctx, { groups: [{ name: "Bills", categories: ["Rent", "rent"] }] })).rejects.toThrow(
      "There's already a category called Rent in Bills. Choose another name.",
    );
    const same = { name: "Bills", categories: ["Rent"] };
    await expect(createCategories(ctx, { groups: [same, same] })).rejects.toThrow("a group called Bills");

    const one = (await createGroup(ctx, { name: "One" })).value.id;
    const two = (await createGroup(ctx, { name: "Two" })).value.id;
    await createCategories(ctx, {
      groups: [
        { id: one, name: "Two", categories: ["Rent"] },
        { id: two, name: "One", categories: ["Rent"] },
      ],
    });
    expect((await db.query.categoryGroups.findFirst({ where: eq(s.categoryGroups.id, one) }))?.name).toBe("Two");
  });

  it("leaves names that are the same already, such as from YNAB, until one is renamed", async () => {
    const { ctx, groceries, dining } = await setup();
    await db.update(s.categories).set({ name: "Groceries" }).where(eq(s.categories.id, dining));
    await updateCategory(ctx, dining, { name: "Groceries", hidden: true });
    await updateCategory(ctx, groceries, { name: "Food" });
  });

  const cash = { kind: "cash", startingBalance: cents(0) } as const;

  it("refuses to undo or redo a rename once another account has the name, until it's free", async () => {
    const { ctx } = await setup();
    const { id } = (await createAccount(ctx, { ...cash, name: "Wallet" })).value;
    const renamed = await updateAccount({ ...ctx, now: NOW + 1000 }, id, { name: "Purse" });
    const other = (await createAccount({ ...ctx, now: NOW + 2000 }, { ...cash, name: "wallet" })).value.id;
    await expect(undoActivity(ctx, renamed.activityId)).rejects.toMatchObject({
      status: 409,
      code: "account_exists",
      message: "Another account is called wallet. Rename that account, then undo the change.",
    });
    await updateAccount(ctx, other, { closed: true });
    await expect(undoActivity(ctx, renamed.activityId)).rejects.toThrow("Another closed account is called wallet.");

    await updateAccount(ctx, other, { name: "Travel" });
    await undoActivity(ctx, renamed.activityId);
    await updateAccount(ctx, other, { name: "Purse" });
    await expect(redoActivity(ctx, renamed.activityId)).rejects.toThrow(
      "Another closed account is called Purse. Rename that account, then redo the change.",
    );
  });

  it("refuses to add an account again by redo once another has its name", async () => {
    const { ctx } = await setup();
    const { activityId } = await createAccount(ctx, { ...cash, name: "Wallet" });
    await undoActivity(ctx, activityId);
    await createAccount(ctx, { ...cash, name: "Wallet" });
    await expect(redoActivity(ctx, activityId)).rejects.toMatchObject({ code: "account_exists" });
  });

  it("refuses to undo renaming, moving or deleting a category once another in the group has its name", async () => {
    const { ctx, groceries, dining } = await setup();
    const { groupId } = (await db.query.categories.findFirst({ where: eq(s.categories.id, groceries) }))!;
    const later = (await createGroup(ctx, { name: "Later" })).value.id;
    const taken = (name: string) => ({
      code: "category_exists",
      message: `Another category in Everyday is called ${name}. Rename that category, then undo the change.`,
    });

    const renamed = await updateCategory(ctx, groceries, { name: "Food" });
    // The same name in another group isn't taken.
    await createCategory(ctx, { groupId: later, name: "Groceries" });
    const other = (await createCategory(ctx, { groupId, name: "Groceries" })).value.id;
    await expect(undoActivity(ctx, renamed.activityId)).rejects.toMatchObject(taken("Groceries"));
    await updateCategory(ctx, other, { name: "Snacks" });
    await undoActivity(ctx, renamed.activityId);

    const moved = await updateCategory(ctx, dining, { groupId: later });
    await updateCategory(ctx, other, { name: "Dining out" });
    await expect(undoActivity(ctx, moved.activityId)).rejects.toMatchObject(taken("Dining out"));

    const gone = await deleteCategory(ctx, other, {});
    await createCategory(ctx, { groupId, name: "Dining out" });
    await expect(undoActivity(ctx, gone.activityId)).rejects.toMatchObject(taken("Dining out"));
  });

  it("refuses to undo renaming or deleting a group once another has its name, but undoes a swap", async () => {
    const { ctx } = await setup();
    const one = (await createGroup(ctx, { name: "One" })).value.id;
    const two = (await createGroup(ctx, { name: "Two" })).value.id;
    const swapped = await createCategories(ctx, {
      groups: [
        { id: one, name: "Two", categories: ["Rent"] },
        { id: two, name: "One", categories: ["Rent"] },
      ],
    });
    await undoActivity(ctx, swapped.activityId);
    await redoActivity(ctx, swapped.activityId);
    await undoActivity(ctx, swapped.activityId);

    const taken = {
      code: "group_exists",
      message: "Another hidden group is called One. Rename that group, then undo the change.",
    };
    const renamed = await updateGroup(ctx, one, { name: "Bills" });
    await updateGroup(ctx, two, { name: "One", hidden: true });
    await expect(undoActivity(ctx, renamed.activityId)).rejects.toMatchObject(taken);
    await updateGroup(ctx, two, { name: "Two", hidden: false });
    await undoActivity(ctx, renamed.activityId);
    const gone = await deleteGroup(ctx, one);
    await updateGroup(ctx, two, { name: "One", hidden: true });
    await expect(undoActivity(ctx, gone.activityId)).rejects.toMatchObject(taken);
  });

  it("refuses to undo deleting or moving a category once its group is deleted, until the group is back", async () => {
    const { ctx, planId, groceries } = await setup();
    const { groupId } = (await db.query.categories.findFirst({ where: eq(s.categories.id, groceries) }))!;
    const bills = (await createGroup(ctx, { name: "Bills" })).value.id;
    const rent = (await createCategory(ctx, { groupId: bills, name: "Rent" })).value.id;
    const power = (await createCategory(ctx, { groupId: bills, name: "Power" })).value.id;
    await assign(ctx, { categoryId: rent, month: DECEMBER, amount: cents(5000) });
    const refused = {
      status: 409,
      code: "group_deleted",
      message: "The Bills group was deleted. Undo deleting the group first.",
    };

    const moved = await updateCategory(ctx, power, { groupId });
    const gone = await deleteCategory(ctx, rent, { moveTo: groceries });
    const group = await deleteGroup(ctx, bills);
    await expect(undoActivity(ctx, gone.activityId)).rejects.toMatchObject(refused);
    await expect(undoActivity(ctx, moved.activityId)).rejects.toMatchObject(refused);
    expect((await stored(planId, DECEMBER)).available(rent)).toBe(0);

    await undoActivity(ctx, group.activityId);
    await undoActivity(ctx, gone.activityId);
    await undoActivity(ctx, moved.activityId);
    expect((await stored(planId, DECEMBER)).available(rent)).toBe(5000);
    await expectConsistent(planId);
  });

  it("refuses to redo moving a category to a group deleted since", async () => {
    const { ctx, groceries } = await setup();
    const bills = (await createGroup(ctx, { name: "Bills" })).value.id;
    const rent = (await createCategory(ctx, { groupId: bills, name: "Rent" })).value.id;
    const moved = await updateCategory(ctx, groceries, { groupId: bills });
    await undoActivity(ctx, moved.activityId);
    await deleteCategory(ctx, rent, {});
    await deleteGroup(ctx, bills);
    await expect(redoActivity(ctx, moved.activityId)).rejects.toMatchObject({ code: "group_deleted" });
  });

  it("refuses to redo deleting a group while it has categories, as deleting it is", async () => {
    const { ctx, groceries } = await setup();
    const refused = {
      status: 422,
      code: "group_not_empty",
      message: "Bills still has categories. Delete or move them first.",
    };
    const bills = (await createGroup(ctx, { name: "Bills" })).value.id;
    const inUse = async () =>
      (await db.query.categoryGroups.findFirst({ where: eq(s.categoryGroups.id, bills) }))?.deletedAt === null;

    // With no category ever in it, deleting the group removes its row.
    const removed = await deleteGroup(ctx, bills);
    await undoActivity(ctx, removed.activityId);
    const rent = (await createCategory(ctx, { groupId: bills, name: "Rent" })).value.id;
    await expect(redoActivity(ctx, removed.activityId)).rejects.toMatchObject(refused);
    expect(await inUse()).toBe(true);

    // With a deleted one still pointing at it, the group is marked deleted.
    await deleteCategory(ctx, rent, {});
    const marked = await deleteGroup(ctx, bills);
    await undoActivity(ctx, marked.activityId);
    const moved = await updateCategory(ctx, groceries, { groupId: bills });
    await expect(redoActivity(ctx, marked.activityId)).rejects.toMatchObject(refused);
    expect(await inUse()).toBe(true);

    await undoActivity(ctx, moved.activityId);
    await redoActivity(ctx, marked.activityId);
    expect(await inUse()).toBe(false);
  });

  it("still undoes and redoes other changes to names that are the same already", async () => {
    const { ctx, groceries, dining } = await setup();
    await db.update(s.categories).set({ name: "Groceries" }).where(eq(s.categories.id, dining));
    const hidden = await updateCategory(ctx, groceries, { hidden: true });
    await undoActivity(ctx, hidden.activityId);
    await expect(redoActivity(ctx, hidden.activityId)).resolves.toBeTruthy();
  });

  it("redoes the first account with money in it, whatever has the income group's name by then", async () => {
    const { ctx } = await setup();
    const emptied = ulid();
    await db.insert(s.plans).values({ id: emptied, householdId: ctx.user.householdId, name: "New", personName: "Sam" });
    const fresh = { ...ctx, planId: emptied };
    const added = await createAccount(fresh, { ...cash, name: "Wallet", startingBalance: cents(100) });
    await undoActivity(fresh, added.activityId);
    await createGroup(fresh, { name: "Income" });
    await expect(redoActivity(fresh, added.activityId)).resolves.toBeTruthy();
  });
});

describe("managing categories", () => {
  it("names a merge as one in Activity, even with nothing to move", async () => {
    const { ctx, groceries, dining } = await setup();
    const result = await deleteCategory(ctx, dining, { moveTo: groceries, merge: true });
    expect(result.summary).toBe("Merged Dining out into Groceries");
    await expect(deleteCategory(ctx, groceries, { merge: true })).rejects.toThrow(
      "Choose a category to merge Groceries into",
    );
  });

  it("reads only the two categories' assigned money when moving it, however many others there are", async () => {
    const { ctx, planId, groceries, dining } = await setup();
    const { groupId } = (await db.query.categories.findFirst({ where: eq(s.categories.id, dining) }))!;
    const months = monthRange("2024-01", DECEMBER);
    const others = Array.from({ length: 40 }, () => ulid());
    const give = (categoryIds: string[], inMonths: string[]) =>
      db.run(sql`
        INSERT INTO assignments (plan_id, month, category_id, amount, created_at, updated_at)
        SELECT ${planId}, m.value, c.value, 100, ${NOW}, ${NOW}
        FROM json_each(${JSON.stringify(inMonths)}) m, json_each(${JSON.stringify(categoryIds)}) c`);
    await db.run(sql`
      INSERT INTO categories (id, plan_id, group_id, name, created_at, updated_at)
      SELECT value, ${planId}, ${groupId}, value, ${NOW}, ${NOW} FROM json_each(${JSON.stringify(others)})`);
    await give(others, months);
    // The first and last months are among those moved, and only some are in both.
    await give([dining], [months[0]!, "2025-06", "2025-07", DECEMBER]);
    await give([groceries], ["2025-07", "2025-08"]);
    await db.batch((await rebuildStatements(db, planId, DECEMBER)) as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
    const assigned = async (categoryId: string) =>
      (
        await db
          .select()
          .from(s.assignments)
          .where(and(eq(s.assignments.planId, planId), eq(s.assignments.categoryId, categoryId)))
      ).map((a) => [a.month, a.amount]);

    const noted = readsNoted();
    const { activityId } = await deleteCategory({ ...ctx, db: noted.db }, dining, { moveTo: groceries });
    // Every assignment in the plan is 1,446.
    expect(Math.max(...noted.of("assignments"))).toBeLessThan(200);
    expect(await assigned(dining)).toEqual([]);
    expect(await assigned(groceries)).toEqual([
      [months[0], 100],
      ["2025-06", 100],
      ["2025-07", 200],
      ["2025-08", 100],
      [DECEMBER, 100],
    ]);
    await expectConsistent(planId);

    await undoActivity(ctx, activityId);
    expect(await assigned(dining)).toHaveLength(4);
    expect(await assigned(groceries)).toHaveLength(2);
    await expectConsistent(planId);
  });

  it("moves scheduled transactions when merging a category that has nothing else, and undoes", async () => {
    const { ctx, chequing, groceries, dining } = await setup();
    const { value } = await createScheduled(ctx, {
      accountId: chequing,
      date: "2026-12-20",
      frequency: "monthly",
      payee: "Earls Kitchen",
      lines: [{ categoryId: dining, amount: cents(-4000) }],
    });
    const category = async () =>
      (
        await db.query.scheduledTransactionLines.findFirst({
          where: eq(s.scheduledTransactionLines.scheduledId, value.id),
        })
      )?.categoryId;

    const result = await deleteCategory(ctx, dining, { moveTo: groceries, merge: true });
    expect(await category()).toBe(groceries);
    await undoActivity(ctx, result.activityId);
    expect(await category()).toBe(dining);
  });

  it("moves shared category matches when merging, and undoes", async () => {
    const { ctx, planId, user, groceries, dining } = await setup();
    const plan = (await db.query.plans.findFirst({ where: eq(s.plans.id, planId) }))!;
    const [food, fun] = await createSharedCategories(db, user, ["Food", "Fun"], NOW);
    await setMappings(
      db,
      user,
      plan,
      {
        import: [{ categoryId: dining, sharedCategoryId: food!.id }],
        settlement: [
          { sharedCategoryId: food!.id, categoryId: dining },
          { sharedCategoryId: fun!.id, categoryId: dining },
        ],
      },
      NOW,
    );
    const matches = async () =>
      (await db.select().from(s.sharedCategoryMappings).where(eq(s.sharedCategoryMappings.planId, planId)))
        .map(
          (m) =>
            `${m.kind} ${m.sharedCategoryId === food!.id ? "Food" : "Fun"} ${m.categoryId === groceries ? "Groceries" : "Dining out"}`,
        )
        .sort();

    const result = await deleteCategory(ctx, dining, { moveTo: groceries, merge: true });
    expect(await matches()).toEqual(["import Food Groceries", "settlement Food Groceries", "settlement Fun Groceries"]);
    await undoActivity(ctx, result.activityId);
    expect(await matches()).toEqual([
      "import Food Dining out",
      "settlement Food Dining out",
      "settlement Fun Dining out",
    ]);

    // Groceries counts in Fun already, so it stays there. Settling up Food still needs somewhere to go.
    await setMappings(db, user, plan, { import: [{ categoryId: groceries, sharedCategoryId: fun!.id }] }, NOW);
    await deleteCategory(ctx, dining, { moveTo: groceries, merge: true });
    expect((await matches()).filter((m) => m.endsWith("Groceries"))).toEqual([
      "import Fun Groceries",
      "settlement Food Groceries",
      "settlement Fun Groceries",
    ]);
  });

  it("asks where the history goes, then moves spending and assigned money there, and undoes", async () => {
    const { ctx, planId, chequing, groceries, dining } = await setup();
    await assign(ctx, { categoryId: groceries, month: DECEMBER, amount: cents(70000) });
    await assign(ctx, { categoryId: dining, month: DECEMBER, amount: cents(25000) });
    await assign(ctx, { categoryId: dining, month: "2026-11", amount: cents(10000) });
    await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-12-11",
      payee: "Earls Kitchen",
      lines: [{ categoryId: dining, amount: cents(-4000) }],
    });
    await expect(deleteCategory(ctx, dining, {})).rejects.toThrow("Choose a category to move them to");

    const result = await deleteCategory(ctx, dining, { moveTo: groceries });
    expect(result.summary).toBe("Deleted Dining out and moved 1 transaction and its assigned money to Groceries");
    const december = await stored(planId, DECEMBER);
    // Groceries gets both months' assigned money, less the $40 spent.
    expect(december.available(groceries)).toBe(70000 + 25000 + 10000 - 4000);
    expect(december.waiting).toBe(300000 - 105000);
    await expectConsistent(planId);

    await undoActivity(ctx, result.activityId);
    const restored = await stored(planId, DECEMBER);
    expect(restored.available(groceries)).toBe(70000);
    expect(restored.available(dining)).toBe(25000 + 10000 - 4000);
    await expectConsistent(planId);
  });

  it("refuses to delete the income category", async () => {
    const { ctx, planId } = await setup();
    const income = await db.query.categories.findFirst({
      where: and(eq(s.categories.planId, planId), eq(s.categories.role, "income")),
    });
    await expect(deleteCategory(ctx, income?.id as string, {})).rejects.toThrow("managed by Allot");
  });

  it("keeps spending with no category in Needs a category until it gets one, without touching Waiting for a job", async () => {
    const { ctx, planId, visa, groceries } = await setup();
    const { value } = await createTransaction(ctx, {
      accountId: visa,
      date: "2026-12-05",
      lines: [{ categoryId: null, amount: cents(-3899) }],
    });
    const december = await stored(planId, DECEMBER);
    expect(december.needsCategory).toBe(-3899);
    expect(december.waiting).toBe(300000);
    await expectConsistent(planId);
    await updateTransaction(ctx, value.id, {
      accountId: visa,
      date: "2026-12-05",
      lines: [{ categoryId: groceries, amount: cents(-3899) }],
    });
    const categorised = await stored(planId, DECEMBER);
    expect(categorised.needsCategory).toBe(0);
    expect(categorised.available(groceries)).toBe(-3899);
    await expectConsistent(planId);
  });

  it("deletes a group only once it's empty, and keeps it for its deleted categories' history", async () => {
    const { ctx, planId, groceries, dining } = await setup();
    const group = await db.query.categoryGroups.findFirst({
      where: and(eq(s.categoryGroups.planId, planId), eq(s.categoryGroups.name, "Everyday")),
    });
    await expect(deleteGroup(ctx, group?.id as string)).rejects.toThrow("still has categories");
    await deleteCategory(ctx, groceries, {});
    await deleteCategory(ctx, dining, {});
    await deleteGroup(ctx, group?.id as string);
    expect(
      (await db.query.categoryGroups.findFirst({ where: eq(s.categoryGroups.id, group?.id as string) }))?.deletedAt,
    ).toBe(NOW);
  });

  it("reorders a group's categories, and refuses an order that leaves one out", async () => {
    const { ctx, planId, groceries, dining } = await setup();
    const group = await db.query.categoryGroups.findFirst({
      where: and(eq(s.categoryGroups.planId, planId), eq(s.categoryGroups.name, "Everyday")),
    });
    await orderCategories(ctx, group?.id as string, [dining, groceries]);
    const sorted = await db
      .select()
      .from(s.categories)
      .where(eq(s.categories.groupId, group?.id as string))
      .orderBy(s.categories.sort);
    expect(sorted.map((c) => c.id)).toEqual([dining, groceries]);
    await expect(orderCategories(ctx, group?.id as string, [dining])).rejects.toThrow("list each item once");
  });
});

describe("closing accounts", () => {
  it("closes an account only at $0.00", async () => {
    const { ctx, chequing, visa } = await setup();
    await expect(updateAccount(ctx, chequing, { closed: true })).rejects.toThrow("has a balance of $3,000.00");
    expect((await updateAccount(ctx, visa, { closed: true })).summary).toBe("Closed Scotiabank Visa");
  });
});

describe("targets and notes", () => {
  it("names the category when the targets fill one", async () => {
    const { ctx, groceries } = await setup();
    const result = await assignMany(ctx, {
      month: DECEMBER,
      reason: "targets",
      amounts: [{ categoryId: groceries, amount: cents(60000) }],
    });
    expect(result.summary).toBe("Assigned $600.00 to Groceries to reach its target for December 2026");
  });

  it("says what changed about a category", async () => {
    const { ctx, groceries } = await setup();
    expect((await updateCategory(ctx, groceries, { monthlyTarget: 50000 })).summary).toBe(
      "Set a $500.00 monthly target for Groceries",
    );
    expect((await updateCategory(ctx, groceries, { name: "Food", monthlyTarget: null })).summary).toBe(
      "Renamed Groceries to Food and removed the monthly target for Food",
    );
  });

  it("assigns several categories in one change with one undo", async () => {
    const { ctx, planId, groceries, dining } = await setup();
    await assign(ctx, { categoryId: dining, month: DECEMBER, amount: cents(5000) });
    const result = await assignMany(ctx, {
      month: DECEMBER,
      reason: "targets",
      amounts: [
        { categoryId: groceries, amount: cents(60000) },
        { categoryId: dining, amount: cents(20000) },
      ],
    });
    expect(result.summary).toBe("Assigned $750.00 to 2 categories to reach their targets for December 2026");
    expect((await stored(planId, DECEMBER)).waiting).toBe(300000 - 80000);
    await undoActivity(ctx, result.activityId);
    expect((await stored(planId, DECEMBER)).waiting).toBe(300000 - 5000);
    await expectConsistent(planId);
  });
});
