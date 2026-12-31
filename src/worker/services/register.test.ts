/** Reconciling, bulk edits, payees and scheduled transactions (product plan §5.3), on local D1. Everything is made up. */
import { env } from "cloudflare:workers";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { cents } from "../../domain/money";
import { lastCategory, payeeList, register } from "../queries/lists";
import { readsNoted } from "../test/rowsRead";
import { createAccount, updateAccount } from "./accounts";
import { applyBankPage } from "./bankSync";
import { type BulkChange, bulkEdit } from "./bulk";
import { createCategory, createGroup, deleteCategory } from "./categories";
import { reconcile, reconcileView } from "./reconcile";
import {
  createScheduled,
  deleteScheduled,
  enterDue,
  enterDueEverywhere,
  enterNow,
  scheduledList,
  type ScheduleInput,
  skipScheduled,
  updateScheduled,
} from "./scheduled";
import { createPair } from "./sharing";
import { accountTotalsStatement, rebuildStatements } from "./totals";
import { createTransaction, createTransfer, deleteTransaction, setCleared, updateTransaction } from "./transactions";
import { redoActivity, undoActivity } from "./undo";
import type { UndoRecipe, WriteContext } from "./write";

const db = drizzle(env.DB, { schema: s });
/** 1 p.m. on Dec 18, 2026 in Vancouver. */
const NOW = Date.UTC(2026, 11, 18, 21);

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
  let tick = 0;
  /** Each write a little after the one before, as in life: Undo tells changes apart by their time. */
  const at = (now = NOW): WriteContext => ({ db, user, planId, now: now + ++tick });
  const group = (await createGroup(at(), { name: "Everyday" })).value;
  const category = async (name: string) => (await createCategory(at(), { groupId: group.id, name })).value.id;
  const account = async (name: string, kind: s.AccountKind, balance = 0) =>
    (await createAccount(at(), { name, kind, startingBalance: cents(balance), date: "2026-11-01" })).value.id;
  const chequing = await account("Chequing", "chequing", 300_000);
  const visa = await account("Visa", "credit_card");
  const tfsa = await account("TFSA", "investment");
  const groceries = await category("Groceries");
  const rent = await category("Rent");
  const spend = async (amount: number, over: Partial<Parameters<typeof createTransaction>[1]> = {}) =>
    (
      await createTransaction(at(), {
        accountId: chequing,
        date: "2026-12-10",
        payee: "Costco",
        lines: [{ categoryId: groceries, amount: cents(amount) }],
        ...over,
      })
    ).value.id;
  return { at, user, householdId, planId, chequing, visa, tfsa, groceries, rent, spend };
}

const row = async (id: string) => (await db.query.transactions.findFirst({ where: eq(s.transactions.id, id) }))!;
const linesOf = (id: string) => db.query.transactionLines.findMany({ where: eq(s.transactionLines.transactionId, id) });
const live = (accountId: string) =>
  db.query.transactions.findMany({
    where: and(eq(s.transactions.accountId, accountId), isNull(s.transactions.deletedAt)),
    orderBy: s.transactions.date,
  });
const expectConsistent = async (planId: string) =>
  expect(await rebuildStatements(db, planId, "2026-12")).toHaveLength(0);

describe("payees", () => {
  it("lists the ones in use, and the category each was last given", async () => {
    const { planId, spend, rent, groceries } = await setup();
    await spend(-1000, { date: "2026-12-01", lines: [{ categoryId: rent, amount: cents(-1000) }] });
    await spend(-2000, { date: "2026-12-02" });
    // A split says nothing about which category to fill in.
    await spend(-3000, {
      date: "2026-12-03",
      lines: [
        { categoryId: rent, amount: cents(-1000) },
        { categoryId: groceries, amount: cents(-2000) },
      ],
    });
    const typo = await spend(-100, { payee: "Cosctco" });
    await db.update(s.transactions).set({ deletedAt: NOW }).where(eq(s.transactions.id, typo));
    const payees = await payeeList(db, planId);
    expect(payees.map((p) => p.name)).toEqual(["Costco", "Starting balance"]);
    expect(await lastCategory(db, planId, payees[0]!.id)).toBe(groceries);
    expect(await lastCategory(db, ulid(), payees[0]!.id)).toBeNull();
  });
});

describe("reconciling", () => {
  it("marks what's cleared, leaves the rest, and Undo takes the mark off", async () => {
    const { at, planId, chequing, spend } = await setup();
    const cleared = await spend(-5000, { cleared: "cleared" });
    const open = await spend(-700);
    const waiting = await spend(-300, { cleared: "cleared" });
    await db.update(s.transactions).set({ needsReview: true }).where(eq(s.transactions.id, waiting));

    expect(await reconcileView(db, planId, chequing)).toMatchObject({
      clearedBalance: 294_700,
      toReconcile: 2,
      toApprove: 1,
      bank: null,
    });
    const done = await reconcile(at(), chequing, { balance: cents(294_700), clearedBalance: cents(294_700) });
    expect(done.value).toEqual({ reconciled: 2, adjustment: 0 });
    expect(done.summary).toBe("Reconciled Chequing at $2,947.00");
    expect(done.register).toBeNull();
    expect((await row(cleared)).cleared).toBe("reconciled");
    expect((await row(open)).cleared).toBe("uncleared");
    expect((await row(waiting)).cleared).toBe("cleared");
    expect((await reconcileView(db, planId, chequing)).lastReconciledBalance).toBe(294_700);

    await undoActivity(at(), done.activityId);
    expect((await row(cleared)).cleared).toBe("cleared");
    expect((await reconcileView(db, planId, chequing)).lastReconciledAt).toBeNull();
  });

  it("reads what isn't reconciled yet, not the account's history", async () => {
    const { at, planId, chequing, visa, spend } = await setup();
    const rows = Array.from({ length: 300 }, () => ({
      id: ulid(),
      planId,
      accountId: chequing,
      date: "2026-11-20",
      amount: -100,
      cleared: "reconciled" as const,
    }));
    for (let i = 0; i < rows.length; i += 6) await db.insert(s.transactions).values(rows.slice(i, i + 6));
    await db.batch([accountTotalsStatement(db, planId)]);
    await spend(-5000, { cleared: "cleared" });
    const open = [await spend(-700), await spend(-800, { date: "2026-12-12" })];
    await deleteTransaction(at(), await spend(-900));
    await deleteTransaction(at(), await spend(-950, { cleared: "cleared" }));
    await spend(-600, { accountId: visa });

    const queries: { text: string; params: unknown[] }[] = [];
    const logged = drizzle(env.DB, {
      schema: s,
      logger: { logQuery: (text, params) => queries.push({ text, params }) },
    });
    // 3,000 less the 300 reconciled and the one cleared; what isn't cleared, or is deleted, doesn't count.
    expect(await reconcileView(logged, planId, chequing)).toMatchObject({
      clearedBalance: 265_000,
      toReconcile: 2,
      toApprove: 0,
    });
    const list = await register(logged, planId, { accountId: chequing, status: "uncleared", limit: 50 });
    expect(list.transactions.map((t) => t.id)).toEqual(open.toReversed());
    expect(list.total).toBe(2);
    let read = 0;
    for (const { text, params } of queries)
      read += (
        await env.DB.prepare(text)
          .bind(...params)
          .all()
      ).meta.rows_read;
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(50);
    // Production D1 plans a query before it knows its bound values, so the index's condition has to be written in.
    expect(queries.filter((q) => q.text.includes(`"cleared" <> 'reconciled'`))).toHaveLength(2);
  });

  it("undoes a reconciliation without reading the account's history before what it marked", async () => {
    const { at, planId, chequing, spend } = await setup();
    await reconcile(at(), chequing, { balance: cents(300_000), clearedBalance: cents(300_000) });
    const rows = Array.from({ length: 300 }, () => ({
      id: ulid(),
      planId,
      accountId: chequing,
      date: "2026-11-20",
      amount: 0,
      cleared: "reconciled" as const,
    }));
    for (let i = 0; i < rows.length; i += 6) await db.insert(s.transactions).values(rows.slice(i, i + 6));
    // Waiting to be approved, so it isn't marked, however early its date.
    const waiting = await spend(-300, { cleared: "cleared", date: "2026-11-05" });
    await db.update(s.transactions).set({ needsReview: true }).where(eq(s.transactions.id, waiting));
    const later = await spend(-2000, { cleared: "cleared", date: "2026-12-12" });
    const earliest = await spend(-1000, { cleared: "cleared", date: "2026-12-02" });
    const done = await reconcile(at(), chequing, { balance: cents(296_700), clearedBalance: cents(296_700) });
    expect(done.value.reconciled).toBe(2);

    const noted = readsNoted();
    await undoActivity({ ...at(), db: noted.db }, done.activityId);
    expect([(await row(earliest)).cleared, (await row(later)).cleared]).toEqual(["cleared", "cleared"]);
    const reads = noted.updating("transactions");
    expect(reads).toHaveLength(1);
    expect(reads[0]).toBeGreaterThan(0);
    expect(reads[0]).toBeLessThan(20);
  });

  it("undoes a reconciliation saved before its earliest date was", async () => {
    const { at, chequing, spend } = await setup();
    const id = await spend(-5000, { cleared: "cleared" });
    const done = await reconcile(at(), chequing, { balance: cents(295_000), clearedBalance: cents(295_000) });
    const saved = eq(s.activityLog.id, done.activityId);
    const entry = (await db.query.activityLog.findFirst({ where: saved }))!;
    const { changes, locked } = entry.undo as UndoRecipe;
    const { accountId, at: marked } = locked!;
    await db
      .update(s.activityLog)
      .set({ undo: { changes, locked: { accountId, at: marked } } })
      .where(saved);
    await undoActivity(at(), done.activityId);
    expect((await row(id)).cleared).toBe("cleared");
  });

  it("only undoes its own marks", async () => {
    const { at, chequing, spend } = await setup();
    const first = await spend(-5000, { cleared: "cleared" });
    await reconcile(at(), chequing, { balance: cents(295_000), clearedBalance: cents(295_000) });
    const second = await spend(-1000, { cleared: "cleared" });
    const later = await reconcile(at(), chequing, { balance: cents(294_000), clearedBalance: cents(294_000) });
    await undoActivity(at(), later.activityId);
    expect((await row(first)).cleared).toBe("reconciled");
    expect((await row(second)).cleared).toBe("cleared");
  });

  it("refuses a difference, or puts it in as an adjustment", async () => {
    const { at, planId, chequing, tfsa } = await setup();
    const input = { balance: cents(299_680), clearedBalance: cents(300_000) };
    await expect(reconcile(at(), chequing, input)).rejects.toMatchObject({ code: "balance_differs" });
    await expect(reconcile(at(), chequing, { ...input, clearedBalance: cents(1) })).rejects.toMatchObject({
      code: "balance_changed",
    });
    const done = await reconcile(at(), chequing, { ...input, adjust: true });
    expect(done.value.adjustment).toBe(-320);
    const adjustment = (await live(chequing)).find((t) => t.amount === -320)!;
    expect(adjustment).toMatchObject({ source: "adjustment", cleared: "reconciled", date: "2026-12-18" });
    const income = await db.query.categories.findFirst({
      where: and(eq(s.categories.planId, planId), eq(s.categories.role, "income")),
    });
    expect((await linesOf(adjustment.id))[0]!.categoryId).toBe(income!.id);
    await expectConsistent(planId);
    await undoActivity(at(), done.activityId);
    expect((await live(chequing)).map((t) => [t.amount, t.cleared])).toEqual([[300_000, "cleared"]]);
    await expectConsistent(planId);

    // A tracking account's gain or loss has no category.
    await reconcile(at(), tfsa, { balance: cents(50_000), clearedBalance: cents(0), adjust: true });
    expect((await linesOf((await live(tfsa))[0]!.id))[0]!.categoryId).toBeNull();
    await expectConsistent(planId);
  });

  it("makes a transaction cleared when its amount changes or not cleared when asked, and keeps it reconciled otherwise", async () => {
    const { at, chequing, groceries, rent, spend } = await setup();
    const id = await spend(-5000, { cleared: "cleared" });
    await reconcile(at(), chequing, { balance: cents(295_000), clearedBalance: cents(295_000) });
    const input = { accountId: chequing, date: "2026-12-11", payee: "Costco" };
    await updateTransaction(at(), id, { ...input, lines: [{ categoryId: rent, amount: cents(-5000) }] });
    expect((await row(id)).cleared).toBe("reconciled");
    const { activityId } = await updateTransaction(at(), id, {
      ...input,
      cleared: "uncleared",
      lines: [{ categoryId: rent, amount: cents(-5000) }],
    });
    expect((await row(id)).cleared).toBe("uncleared");
    await undoActivity(at(), activityId);
    // The form sends "cleared" for a reconciled one that's still ticked.
    await updateTransaction(at(), id, {
      ...input,
      cleared: "cleared",
      lines: [{ categoryId: rent, amount: cents(-5000) }],
    });
    expect((await row(id)).cleared).toBe("reconciled");
    await updateTransaction(at(), id, { ...input, lines: [{ categoryId: groceries, amount: cents(-5100) }] });
    expect((await row(id)).cleared).toBe("cleared");
  });

  it("keeps the mark when it's ticked cleared, and has the register read it again", async () => {
    const { at, planId, chequing, spend } = await setup();
    const id = await spend(-5000, { cleared: "cleared" });
    const done = await reconcile(at(), chequing, { balance: cents(295_000), clearedBalance: cents(295_000) });
    const reconciled = await row(id);
    // As from a register that was opened before the reconciliation.
    const ticked = await setCleared(at(), id, true);
    expect(ticked.register).toEqual({ dates: [reconciled.date], lineIds: [] });
    expect(ticked.affects).toContain("register");
    expect(await row(id)).toEqual(reconciled);
    await expectConsistent(planId);
    // Undoing the reconciliation still takes the mark off.
    await undoActivity(at(), done.activityId);
    expect((await row(id)).cleared).toBe("cleared");
    await expectConsistent(planId);
  });

  it("keeps the mark when it's unticked where it still showed as only cleared", async () => {
    const { at, planId, chequing, spend } = await setup();
    const id = await spend(-5000, { cleared: "cleared" });
    const done = await reconcile(at(), chequing, { balance: cents(295_000), clearedBalance: cents(295_000) });
    const reconciled = await row(id);
    const unticked = await setCleared(at(), id, false, "cleared");
    expect(unticked.summary).toMatch(/^Left .* as reconciled$/);
    expect(unticked.register).toEqual({ dates: [reconciled.date], lineIds: [] });
    expect(await row(id)).toEqual(reconciled);
    // Undoing the reconciliation still takes the mark off.
    await undoActivity(at(), done.activityId);
    expect((await row(id)).cleared).toBe("cleared");
    await reconcile(at(), chequing, { balance: cents(295_000), clearedBalance: cents(295_000) });
    // Unticked where it showed as reconciled, it's meant.
    await setCleared(at(), id, false, "reconciled");
    expect((await row(id)).cleared).toBe("uncleared");
    await expectConsistent(planId);
  });

  it("offers the linked bank's balance", async () => {
    const { planId, chequing } = await setup();
    await linkBank(planId, [["chq", chequing]], 123_45);
    expect((await reconcileView(db, planId, chequing)).bank).toEqual({ balance: 123_45, at: NOW, name: "TD" });
  });
});

describe("bulk edits", () => {
  const edit = (ctx: WriteContext, transactionIds: string[], change: BulkChange) =>
    bulkEdit(ctx, { transactionIds, change });

  it("recategorizes, passing over splits and transfers, with one undo", async () => {
    const { at, planId, chequing, visa, groceries, rent, spend } = await setup();
    const a = await spend(-1000);
    const b = await spend(-2000, { date: "2026-11-20" });
    const split = await spend(-3000, {
      lines: [
        { categoryId: groceries, amount: cents(-1000) },
        { categoryId: null, amount: cents(-2000) },
      ],
    });
    const transfer = (
      await createTransfer(at(), { fromAccountId: chequing, toAccountId: visa, amount: cents(500), date: "2026-12-12" })
    ).value.from.id;
    const done = await edit(at(), [a, b, split, transfer], { kind: "categorise", categoryId: rent });
    expect(done.summary).toBe("Moved 2 transactions to Rent (2 left as they were)");
    expect([(await linesOf(a))[0]!.categoryId, (await linesOf(b))[0]!.categoryId]).toEqual([rent, rent]);
    expect((await linesOf(split)).map((l) => l.categoryId).sort()).toEqual([groceries, null].sort());
    await expectConsistent(planId);
    await undoActivity(at(), done.activityId);
    expect((await linesOf(a))[0]!.categoryId).toBe(groceries);
    await expectConsistent(planId);
    await expect(edit(at(), [transfer], { kind: "categorise", categoryId: rent })).rejects.toMatchObject({
      code: "nothing_to_change",
    });
  });

  it("gives a category to a transfer that leaves the budget", async () => {
    const { at, planId, chequing, tfsa, groceries, rent } = await setup();
    const { from, to } = (
      await createTransfer(at(), {
        fromAccountId: chequing,
        toAccountId: tfsa,
        amount: cents(500),
        date: "2026-12-12",
        categoryId: groceries,
      })
    ).value;
    await edit(at(), [from.id, to.id], { kind: "categorise", categoryId: rent });
    expect((await linesOf(from.id))[0]!.categoryId).toBe(rent);
    expect((await linesOf(to.id))[0]!.categoryId).toBeNull();
    await expectConsistent(planId);
  });

  it("deletes many, both sides of transfers, reconciled ones too", async () => {
    const { at, planId, chequing, visa, spend } = await setup();
    const ids = [];
    // More than one query's worth of bound values.
    for (let i = 0; i < 5; i++) ids.push(await spend(-100 - i));
    const { from, to } = (
      await createTransfer(at(), { fromAccountId: chequing, toAccountId: visa, amount: cents(500), date: "2026-12-12" })
    ).value;
    await db.update(s.transactions).set({ cleared: "reconciled" }).where(eq(s.transactions.id, to.id));
    // Changed outside the app, so the stored balances are worked out again.
    await db.batch([accountTotalsStatement(db, planId)]);
    const done = await edit(at(), [...ids, from.id], { kind: "delete" });
    expect(done.summary).toBe("Deleted 6 transactions");
    expect(await live(visa)).toHaveLength(0);
    expect(await live(chequing)).toHaveLength(1);
    await expectConsistent(planId);
    await undoActivity(at(), done.activityId);
    expect(await live(chequing)).toHaveLength(7);
    expect((await row(to.id)).cleared).toBe("reconciled");
    await expectConsistent(planId);
  });

  it("takes as many as the limit allows", async () => {
    const { at, planId, chequing, groceries, rent } = await setup();
    const ids = Array.from({ length: 500 }, () => ulid());
    const stamp = { createdAt: NOW, updatedAt: NOW };
    for (let i = 0; i < 500; i += 4) {
      const part = ids.slice(i, i + 4);
      await db.batch([
        db
          .insert(s.transactions)
          .values(part.map((id) => ({ id, planId, accountId: chequing, date: "2026-12-05", amount: -100, ...stamp }))),
        db.insert(s.transactionLines).values(
          part.map((id) => ({
            id: ulid(),
            transactionId: id,
            planId,
            categoryId: groceries,
            amount: -100,
            month: "2026-12",
            ...stamp,
          })),
        ),
      ]);
    }
    // Changed outside the app, so the stored balances are worked out again.
    await db.batch([accountTotalsStatement(db, planId)]);
    expect((await edit(at(), ids, { kind: "categorise", categoryId: rent })).value.changed).toBe(500);
    const deletedAll = await edit(at(), ids, { kind: "delete" });
    await undoActivity(at(), deletedAll.activityId);
    expect(await live(chequing)).toHaveLength(501);
    await expectConsistent(planId);
  });

  it("marks cleared, where reconciled ones already are, and not cleared", async () => {
    const { at, spend } = await setup();
    const a = await spend(-1000);
    const reconciled = await spend(-2000);
    await db.update(s.transactions).set({ cleared: "reconciled" }).where(eq(s.transactions.id, reconciled));
    expect((await edit(at(), [a, reconciled], { kind: "cleared", cleared: true })).value).toEqual({
      changed: 1,
      left: 1,
    });
    expect((await row(reconciled)).cleared).toBe("reconciled");
    await edit(at(), [a, reconciled], { kind: "cleared", cleared: false });
    expect([(await row(a)).cleared, (await row(reconciled)).cleared]).toEqual(["uncleared", "uncleared"]);
  });

  it("marks cleared, and has the register read again one reconciled since it showed as not cleared", async () => {
    const { at, planId, chequing, spend } = await setup();
    const since = await spend(-5000, { cleared: "cleared", date: "2026-12-03" });
    const known = await spend(-1000, { cleared: "cleared", date: "2026-12-04" });
    const open = await spend(-2000, { date: "2026-12-05" });
    const balance = { balance: cents(294_000), clearedBalance: cents(294_000) };
    const done = await reconcile(at(), chequing, balance);
    const reconciled = await row(since);

    // Nothing to change, but the register that showed otherwise reads it again.
    const all = await edit(at(), [since], { kind: "cleared", cleared: true, shownUncleared: [since] });
    expect(all.summary).toBe("Marked 1 transaction as cleared");
    expect(all.register).toEqual({ dates: ["2026-12-03"], lineIds: [] });
    expect(await row(since)).toEqual(reconciled);

    const mixed = await edit(at(), [since, known, open], {
      kind: "cleared",
      cleared: true,
      shownUncleared: [since, open],
    });
    expect(mixed.summary).toBe("Marked 2 transactions as cleared (1 left as it was)");
    expect(mixed.value).toEqual({ changed: 2, left: 1 });
    expect(mixed.register?.dates.sort()).toEqual(["2026-12-03", "2026-12-05"]);
    expect(await row(since)).toEqual(reconciled);
    expect((await row(open)).cleared).toBe("cleared");
    await expectConsistent(planId);

    // Undoing it leaves the reconciliation to undo.
    await undoActivity(at(), mixed.activityId);
    expect([(await row(since)).cleared, (await row(open)).cleared]).toEqual(["reconciled", "uncleared"]);
    await undoActivity(at(), done.activityId);
    expect((await row(since)).cleared).toBe("cleared");
    await expectConsistent(planId);

    // Where they all showed as cleared, there's nothing to do.
    await expect(
      edit(at(), [since, known], { kind: "cleared", cleared: true, shownUncleared: [] }),
    ).rejects.toMatchObject({ code: "nothing_to_change" });
  });

  it("marks not cleared, but leaves one reconciled since it showed as only cleared", async () => {
    const { at, planId, chequing, spend } = await setup();
    const since = await spend(-5000, { cleared: "cleared", date: "2026-12-03" });
    const known = await spend(-1000, { cleared: "cleared", date: "2026-12-04" });
    const balance = { balance: cents(294_000), clearedBalance: cents(294_000) };
    const done = await reconcile(at(), chequing, balance);
    const reconciled = await row(since);

    // Nothing to change, but the register that showed otherwise reads it again.
    const left = await edit(at(), [since], { kind: "cleared", cleared: false, shownCleared: [since] });
    expect(left.summary).toBe("Left 1 transaction as reconciled");
    expect(left.value).toEqual({ changed: 0, left: 1 });
    expect(left.register).toEqual({ dates: ["2026-12-03"], lineIds: [] });
    expect(await row(since)).toEqual(reconciled);

    const mixed = await edit(at(), [since, known], { kind: "cleared", cleared: false, shownCleared: [since] });
    expect(mixed.summary).toBe("Marked 1 transaction as not cleared (1 left as it was)");
    expect(mixed.register?.dates.sort()).toEqual(["2026-12-03", "2026-12-04"]);
    expect(await row(since)).toEqual(reconciled);
    expect((await row(known)).cleared).toBe("uncleared");
    await expectConsistent(planId);

    // Undoing both still leaves the reconciliation to undo.
    await undoActivity(at(), mixed.activityId);
    expect((await row(known)).cleared).toBe("reconciled");
    await undoActivity(at(), done.activityId);
    expect([(await row(since)).cleared, (await row(known)).cleared]).toEqual(["cleared", "cleared"]);
    await expectConsistent(planId);
  });

  it("marks shared and not shared, passing over transfers", async () => {
    const { at, user, householdId, planId, chequing, visa, spend } = await setup();
    const a = await spend(-1000);
    const b = await spend(-2000);
    await expect(edit(at(), [a], { kind: "share", shared: true })).rejects.toMatchObject({ code: "not_sharing" });
    const otherPlan = ulid();
    await db.insert(s.plans).values({ id: otherPlan, householdId, name: "Riley's plan", personName: "Riley" });
    await createPair(db, user, { planAId: planId, planBId: otherPlan });
    const transfer = (
      await createTransfer(at(), { fromAccountId: chequing, toAccountId: visa, amount: cents(500), date: "2026-12-12" })
    ).value.from.id;
    expect((await edit(at(), [a, b, transfer], { kind: "share", shared: true })).summary).toBe(
      "Marked 2 transactions as shared (1 left as it was)",
    );
    expect(await db.query.sharedItems.findMany({ where: eq(s.sharedItems.payerPlanId, planId) })).toHaveLength(2);
    expect((await edit(at(), [a, b], { kind: "share", shared: false })).value.changed).toBe(2);
    expect(await db.query.sharedItems.findMany({ where: eq(s.sharedItems.payerPlanId, planId) })).toHaveLength(0);
  });

  it("refuses transactions of another plan", async () => {
    const { at } = await setup();
    const other = await setup();
    await expect(edit(at(), [await other.spend(-100)], { kind: "delete" })).rejects.toMatchObject({
      code: "transaction_not_found",
    });
  });
});

/** Links bank accounts of one Fake bank to Allot accounts, fed from Dec 1. */
async function linkBank(planId: string, feeds: [string, string][], balance: number | null = null) {
  const connectionId = ulid();
  await db.insert(s.connections).values({
    id: connectionId,
    planId,
    provider: "fake",
    providerItemId: `item-${connectionId}`,
    institutionName: "TD",
  });
  for (const [providerAccountId, accountId] of feeds) {
    const id = ulid();
    await db.insert(s.connectionAccounts).values({
      id,
      connectionId,
      providerAccountId,
      name: providerAccountId,
      balanceCurrent: balance,
      balanceAt: balance === null ? null : NOW,
    });
    await db
      .insert(s.accountSources)
      .values({ id: ulid(), accountId, connectionAccountId: id, activeFrom: "2026-12-01" });
  }
  return connectionId;
}

describe("scheduled transactions", () => {
  async function withRent(over: Partial<ScheduleInput> = {}) {
    const base = await setup();
    const input: ScheduleInput = {
      accountId: base.chequing,
      frequency: "monthly",
      date: "2027-01-01",
      payee: "Hollyburn",
      memo: "Unit 4",
      lines: [{ categoryId: base.rent, amount: cents(-180_000) }],
      ...over,
    };
    const made = await createScheduled(base.at(), input);
    const next = async (now = NOW) =>
      (await scheduledList(db, base.planId, new Date(now).toISOString().slice(0, 10))).scheduled;
    return { ...base, input, id: made.value.id, made, next };
  }
  /** 1 p.m. on that day in Vancouver. */
  const on = (date: string) => Date.parse(`${date}T21:00:00Z`);

  it("waits until its date, then enters once and moves on", async () => {
    const { at, planId, chequing, rent, made, next } = await withRent();
    expect(made.summary).toBe("Scheduled −$1,800.00 at Hollyburn in Chequing for Jan 1, 2027");
    await expectConsistent(planId);
    expect(await enterDue(at(on("2026-12-31")))).toBeNull();
    expect(await live(chequing)).toHaveLength(1);

    const entered = await enterDue(at(on("2027-01-01")));
    expect(entered!.value.entered).toBe(1);
    expect(await enterDue(at(on("2027-01-01")))).toBeNull();
    const t = (await live(chequing)).at(-1)!;
    expect(t).toMatchObject({
      date: "2027-01-01",
      amount: -180_000,
      cleared: "uncleared",
      needsReview: false,
      source: "manual",
      memo: "Unit 4",
      scheduledId: made.value.id,
    });
    expect((await linesOf(t.id))[0]).toMatchObject({ categoryId: rent, month: "2027-01" });
    expect((await next())[0]).toMatchObject({ nextDate: "2027-02-01", payee: "Hollyburn" });
    const log = await db.query.activityLog.findFirst({ where: eq(s.activityLog.id, entered!.activityId) });
    expect(log).toMatchObject({ actorUserId: null, undoable: false });
    expect(await rebuildStatements(db, planId, "2027-01")).toHaveLength(0);
  });

  it("enters a date once when the cron and the app both try", async () => {
    const { at, chequing } = await withRent();
    const now = on("2027-01-01");
    await Promise.all([enterDue(at(now)), enterDue(at(now)), enterDue(at(now))]);
    expect(await live(chequing)).toHaveLength(2);
  });

  it("catches up on missed dates, each on its own day", async () => {
    const { at, chequing, next } = await withRent();
    expect((await enterDue(at(on("2027-03-05"))))!.summary).toBe("Entered 3 scheduled transactions");
    expect((await live(chequing)).slice(1).map((t) => t.date)).toEqual(["2027-01-01", "2027-02-01", "2027-03-01"]);
    expect((await next())[0]!.nextDate).toBe("2027-04-01");
  });

  it("finishes a one-off, and refuses a past date", async () => {
    const { at, input, next } = await withRent({ frequency: "never" });
    await enterDue(at(on("2027-01-01")));
    expect(await next()).toEqual([]);
    await expect(createScheduled(at(), { ...input, date: "2026-12-17" })).rejects.toMatchObject({
      code: "schedule_in_past",
    });
  });

  it("enters a transfer's two sides, with a category only when it leaves the budget", async () => {
    const { at, planId, chequing, visa, tfsa, groceries, input } = await withRent();
    await createScheduled(at(), {
      ...input,
      payee: null,
      transferAccountId: visa,
      date: "2026-12-20",
      frequency: "never",
      lines: [{ categoryId: null, amount: cents(-50_000) }],
    });
    await createScheduled(at(), {
      ...input,
      payee: null,
      accountId: tfsa,
      transferAccountId: chequing,
      date: "2026-12-20",
      frequency: "never",
      lines: [{ categoryId: groceries, amount: cents(20_000) }],
    });
    await enterDue(at(on("2026-12-20")));
    const [payment] = await live(visa);
    expect(payment).toMatchObject({ amount: 50_000 });
    expect((await row(payment!.transferTransactionId!)).transferTransactionId).toBe(payment!.id);
    const [saved] = await live(tfsa);
    expect(saved!.amount).toBe(20_000);
    expect((await linesOf(saved!.id))[0]).toMatchObject({ categoryId: null, amount: 20_000 });
    expect((await linesOf(saved!.transferTransactionId!))[0]).toMatchObject({ categoryId: groceries, amount: -20_000 });
    await expectConsistent(planId);
  });

  it("changes a transfer split across categories, and enters it split, from either side", async () => {
    const { at, planId, chequing, tfsa, groceries, rent, input, next, id } = await withRent();
    const split = (sign: 1 | -1) => [
      { categoryId: groceries, amount: cents(sign * 1500) },
      { categoryId: rent, amount: cents(sign * 2500) },
    ];
    const once = { ...input, payee: null, date: "2026-12-20", frequency: "never" as const };
    await updateScheduled(at(), id, { ...once, accountId: chequing, transferAccountId: tfsa, lines: split(-1) });
    const [changed] = await next();
    expect(changed!.amount).toBe(-4000);
    expect(changed!.lines).toMatchObject(split(-1));
    await createScheduled(at(), { ...once, accountId: tfsa, transferAccountId: chequing, lines: split(-1) });
    await enterDue(at(on("2026-12-20")));
    const [one, two] = await live(tfsa);
    const [into, out] = one!.amount > 0 ? [one!, two!] : [two!, one!];
    expect(await linesOf(into.transferTransactionId!)).toMatchObject(split(-1));
    expect(await linesOf(out.transferTransactionId!)).toMatchObject(split(1));
    expect(await linesOf(into.id)).toMatchObject([{ categoryId: null, amount: 4000 }]);
    await expectConsistent(planId);
  });

  it("keeps a split's lines in the order they were typed, when changed, undone and entered", async () => {
    const { at, id, input, chequing, groceries, rent, next } = await withRent();
    // Enough lines that they wouldn't come out in order by chance.
    const split = (amounts: number[]) =>
      amounts.map((amount, i) => ({ categoryId: i % 2 ? rent : groceries, amount: cents(amount) }));
    const first = split([-500, -200, -900, -100, -700, -300, -800, -400]);
    const second = split([-300, -800, -100, -600, -900, -200, -700, -500]);
    await updateScheduled(at(), id, { ...input, lines: first });
    expect((await next())[0]!.lines).toMatchObject(first);
    const changed = await updateScheduled(at(), id, { ...input, lines: second });
    expect((await next())[0]!.lines).toMatchObject(second);
    await undoActivity(at(), changed.activityId);
    expect((await next())[0]!.lines).toMatchObject(first);
    await redoActivity(at(), changed.activityId);
    expect((await next())[0]!.lines).toMatchObject(second);

    await enterDue(at(on("2027-01-01")));
    expect(await linesOf((await live(chequing)).at(-1)!.id)).toMatchObject(second);
  });

  it("changes, skips, enters early and deletes, each with Undo", async () => {
    const { at, id, input, chequing, next } = await withRent({ date: "2027-01-31" });
    const changed = await updateScheduled(at(), id, {
      ...input,
      payee: "New landlord",
      lines: [{ categoryId: null, amount: cents(-190_000) }],
    });
    expect(changed.summary).toBe(
      "Changed the payee, category and amount of the scheduled −$1,900.00 at New landlord in Chequing",
    );
    expect((await next())[0]).toMatchObject({ amount: -190_000, payee: "New landlord", lines: [{ categoryId: null }] });
    const skipped = await skipScheduled(at(), id);
    expect(skipped.summary).toContain("on Jan 31, 2027");
    expect((await next())[0]!.nextDate).toBe("2027-02-28");
    await skipScheduled(at(), id);
    expect((await next())[0]!.nextDate).toBe("2027-03-31");

    const early = await enterNow(at(), id);
    expect((await live(chequing)).at(-1)).toMatchObject({ date: "2026-12-18", amount: -190_000 });
    expect((await next())[0]!.nextDate).toBe("2027-04-30");
    await undoActivity(at(), early.activityId);
    expect(await live(chequing)).toHaveLength(1);
    expect((await next())[0]!.nextDate).toBe("2027-03-31");

    const gone = await deleteScheduled(at(), id);
    expect(await next()).toEqual([]);
    await undoActivity(at(), gone.activityId);
    expect(await next()).toHaveLength(1);
  });

  it("follows a deleted category's history, and keeps its account open", async () => {
    const { at, rent, groceries, chequing, spend, next } = await withRent();
    await spend(-300_000, { lines: [{ categoryId: rent, amount: cents(-300_000) }] });
    await expect(updateAccount(at(), chequing, { closed: true })).rejects.toMatchObject({ code: "has_scheduled" });
    await deleteCategory(at(), rent, { moveTo: groceries });
    expect((await next())[0]!.lines[0]!.categoryId).toBe(groceries);
  });

  it("waits while a YNAB import is being checked", async () => {
    const { at, user, planId, chequing } = await withRent();
    await db
      .insert(s.ynabImports)
      .values({ planId, ynabPlanName: "Y", figures: "{}", importedAt: NOW, importedBy: user.id });
    expect(await enterDue(at(on("2027-01-01")))).toBeNull();
    expect((await scheduledList(db, planId, "2027-01-01")).due).toBe(0);
    await db.update(s.ynabImports).set({ acceptedAt: NOW }).where(eq(s.ynabImports.planId, planId));
    await enterDue(at(on("2027-01-01")));
    expect(await live(chequing)).toHaveLength(2);
  });

  it("is entered by the daily cron, in the household's time zone", async () => {
    const { chequing } = await withRent();
    // Late on Dec 31 in Vancouver is already Jan 1 in UTC.
    await enterDueEverywhere(env, Date.UTC(2027, 0, 1, 6));
    expect(await live(chequing)).toHaveLength(1);
    await enterDueEverywhere(env, Date.UTC(2027, 0, 1, 12));
    expect(await live(chequing)).toHaveLength(2);
  });

  const bankTxn = (id: string, providerAccountId: string, date: string, amount: number) => ({
    providerTxnId: id,
    providerAccountId,
    date,
    amount,
    description: "HOLLYBURN PROP MGMT",
    pending: false,
  });

  it("pairs with the bank's when it arrives early, and later when it's already entered", async () => {
    const { at, planId, chequing, rent, next } = await withRent();
    const connectionId = await linkBank(planId, [["chq", chequing]]);
    const early = await applyBankPage(
      { db, connectionId, now: on("2026-12-30") },
      { added: [bankTxn("jan", "chq", "2026-12-30", -180_000), bankTxn("other", "chq", "2026-12-30", -999)] },
    );
    expect(early).toMatchObject({ inserted: 1, matched: 1 });
    const paired = (await live(chequing)).find((t) => t.externalId === "jan")!;
    expect(paired).toMatchObject({
      date: "2026-12-30",
      cleared: "cleared",
      needsReview: false,
      payeeRaw: "HOLLYBURN PROP MGMT",
    });
    expect((await linesOf(paired.id))[0]!.categoryId).toBe(rent);
    expect((await next())[0]!.nextDate).toBe("2027-02-01");
    expect(await enterDue(at(on("2027-01-01")))).toBeNull();

    await enterDue(at(on("2027-02-01")));
    const late = await applyBankPage(
      { db, connectionId, now: on("2027-02-02") },
      { added: [bankTxn("feb", "chq", "2027-02-02", -180_000)] },
    );
    expect(late).toMatchObject({ inserted: 0, matched: 1 });
    expect((await live(chequing)).filter((t) => t.amount === -180_000)).toHaveLength(2);
    expect(await rebuildStatements(db, planId, "2027-02")).toHaveLength(0);
  });

  it("pairs both sides of a transfer that arrive together", async () => {
    const { at, planId, chequing, visa, input } = await withRent();
    await createScheduled(at(), {
      ...input,
      payee: null,
      transferAccountId: visa,
      date: "2026-12-22",
      lines: [{ categoryId: null, amount: cents(-50_000) }],
    });
    const connectionId = await linkBank(planId, [
      ["chq", chequing],
      ["visa", visa],
    ]);
    const result = await applyBankPage(
      { db, connectionId, now: on("2026-12-21") },
      { added: [bankTxn("out", "chq", "2026-12-20", -50_000), bankTxn("in", "visa", "2026-12-21", 50_000)] },
    );
    expect(result).toMatchObject({ inserted: 0, matched: 2 });
    expect((await live(visa)).map((t) => [t.externalId, t.cleared])).toEqual([["in", "cleared"]]);
    expect((await live(chequing)).at(-1)).toMatchObject({
      externalId: "out",
      transferTransactionId: (await live(visa))[0]!.id,
    });
    await expectConsistent(planId);
  });

  it("can be deleted once entered, without coming back", async () => {
    const { at, chequing } = await withRent();
    await enterDue(at(on("2027-01-01")));
    await deleteTransaction(at(on("2027-01-01")), (await live(chequing)).at(-1)!.id);
    expect(await enterDue(at(on("2027-01-01")))).toBeNull();
  });
});
