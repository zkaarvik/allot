/** A closed account keeps its balance: nothing its bank sends, and no change to its transactions, moves it until it's reopened. */
import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { db, expectConsistent, NOW, setup, txn } from "../test/bankPlan";
import { createAccount, updateAccount } from "./accounts";
import { approve, joinSame } from "./approvals";
import { applyBankPage } from "./bankSync";
import { bulkEdit } from "./bulk";
import { listConnections } from "./connections";
import { createScheduled, deleteScheduled, updateScheduled } from "./scheduled";
import { createTransaction, createTransfer, deleteTransaction, setCleared } from "./transactions";
import { redoActivity, undoActivity } from "./undo";
import type { WriteContext } from "./write";

const closedError = { code: "account_closed", message: expect.stringContaining("Old chequing is closed") as string };

const activeSource = (accountId: string) =>
  db.query.accountSources.findFirst({
    where: and(eq(s.accountSources.accountId, accountId), isNull(s.accountSources.activeTo)),
  });
const balanceOf = async (accountId: string) =>
  (await db.query.accountTotals.findFirst({ where: eq(s.accountTotals.accountId, accountId) }))?.balance ?? 0;
const cursorOf = async (connectionId: string) =>
  (await db.query.connections.findFirst({ where: eq(s.connections.id, connectionId) }))!.cursor;
const close = { closed: true };
const reopen = { closed: false };

/** The plan from `setup` with an old chequing account at $0.00: $50.00 in, and $50.00 out in Groceries. */
async function withOldAccount() {
  const base = await setup();
  const { ctx, groceries } = base;
  const old = (await createAccount(ctx, { name: "Old chequing", kind: "chequing", startingBalance: cents(0) })).value
    .id;
  const add = async (amount: number) =>
    (
      await createTransaction(ctx, {
        accountId: old,
        date: "2026-12-10",
        payee: "Corner shop",
        lines: [{ categoryId: groceries, amount: cents(amount) }],
      })
    ).value.id;
  const into = await add(5000);
  const out = await add(-5000);
  return { ...base, old, into, out };
}

describe("a closed account and its bank", () => {
  it("stops the bank on closing, and says so", async () => {
    const { ctx, planId, rrsp, sync } = await setup();
    const closed = await updateAccount(ctx, rrsp, close);
    expect(closed.summary).toBe("Closed RRSP and stopped bringing in transactions from TD td-rrsp");
    expect(await activeSource(rrsp)).toBeUndefined();
    expect(await db.query.accountSources.findFirst({ where: eq(s.accountSources.accountId, rrsp) })).toMatchObject({
      activeTo: "2026-12-15",
    });
    const page = { added: [txn("late", { providerAccountId: "td-rrsp" }), txn("other")] };
    expect(await applyBankPage(sync, page)).toMatchObject({ inserted: 1 });
    expect(await balanceOf(rrsp)).toBe(0);
    await expectConsistent(planId);
  });

  it("brings the bank back when closing is undone, asking again for what it sent meanwhile", async () => {
    const { ctx, rrsp, sync } = await setup();
    await applyBankPage(sync, { added: [], nextCursor: "c1" });
    // Undone before the bank syncs again: nothing was passed over.
    const later = { ...ctx, now: NOW + 1000 };
    const first = await updateAccount(later, rrsp, close);
    await undoActivity(later, first.activityId);
    expect(await activeSource(rrsp)).toBeDefined();
    expect(await cursorOf(sync.connectionId)).toBe("c1");

    const second = await updateAccount({ ...ctx, now: NOW + 2000 }, rrsp, close);
    const page = { added: [txn("late", { providerAccountId: "td-rrsp" })], nextCursor: "c2" };
    await applyBankPage({ ...sync, now: NOW + 3000 }, page);
    await undoActivity({ ...ctx, now: NOW + 4000 }, second.activityId);
    expect(await cursorOf(sync.connectionId)).toBeNull();
    expect(await applyBankPage({ ...sync, now: NOW + 5000 }, page)).toMatchObject({ inserted: 1 });
  });

  it("gets nothing when it was closed with its bank still linked, and reopening ends that link", async () => {
    const { ctx, planId, rrsp, sync } = await setup();
    await db.update(s.accounts).set({ closed: true }).where(eq(s.accounts.id, rrsp));
    await applyBankPage(sync, { added: [txn("late", { providerAccountId: "td-rrsp" })] });
    expect(await balanceOf(rrsp)).toBe(0);
    const [link] = await listConnections(db, { id: planId, currency: "CAD" });
    expect(link!.accounts.filter((a) => a.accountId === null).map((a) => a.name)).toEqual(["td-rrsp"]);

    expect((await updateAccount(ctx, rrsp, reopen)).summary).toBe("Reopened RRSP");
    expect(await activeSource(rrsp)).toBeUndefined();
  });
});

describe("changing a closed account's transactions", () => {
  it("refuses deleting one, or several with only some of them in it", async () => {
    const { ctx, planId, chequing, groceries, old, out } = await withOldAccount();
    const open = await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-12-10",
      lines: [{ categoryId: groceries, amount: cents(-700) }],
    });
    await updateAccount(ctx, old, close);
    await expect(deleteTransaction(ctx, out)).rejects.toMatchObject(closedError);
    const ids = [open.value.id, out];
    await expect(bulkEdit(ctx, { transactionIds: ids, change: { kind: "delete" } })).rejects.toMatchObject(closedError);
    expect(await balanceOf(chequing)).toBe(500_000 - 700);
    expect(await balanceOf(old)).toBe(0);

    await updateAccount(ctx, old, reopen);
    await bulkEdit(ctx, { transactionIds: ids, change: { kind: "delete" } });
    expect(await balanceOf(old)).toBe(5000);
    await expectConsistent(planId);
  });

  it("refuses deleting a transfer whose other side is in it", async () => {
    const { ctx, chequing, old, into } = await withOldAccount();
    await deleteTransaction(ctx, into);
    const transfer = await createTransfer(ctx, {
      fromAccountId: chequing,
      toAccountId: old,
      amount: cents(5000),
      date: "2026-12-11",
    });
    await updateAccount(ctx, old, close);
    const { id } = transfer.value.from;
    await expect(deleteTransaction(ctx, id)).rejects.toMatchObject(closedError);
    await expect(bulkEdit(ctx, { transactionIds: [id], change: { kind: "delete" } })).rejects.toMatchObject(
      closedError,
    );
  });

  it("refuses a category for several, but still marks them cleared and approves what's left", async () => {
    const { ctx, dining, old, into, out } = await withOldAccount();
    await db.update(s.transactions).set({ needsReview: true }).where(eq(s.transactions.id, out));
    await updateAccount(ctx, old, close);
    const transactionIds = [into, out];
    await expect(
      bulkEdit(ctx, { transactionIds, change: { kind: "categorise", categoryId: dining } }),
    ).rejects.toMatchObject(closedError);
    await setCleared(ctx, into, true);
    await bulkEdit(ctx, { transactionIds: [out], change: { kind: "cleared", cleared: true } });
    await approve(ctx, [{ transactionId: out }]);
    expect(await balanceOf(old)).toBe(0);
  });

  it("refuses joining two into one", async () => {
    const { ctx, sync, old, out } = await withOldAccount();
    const source = (await db.query.connectionAccounts.findFirst({
      where: eq(s.connectionAccounts.connectionId, sync.connectionId),
    }))!;
    const other = await createTransaction(ctx, {
      accountId: old,
      date: "2026-12-10",
      lines: [{ categoryId: null, amount: cents(-5000) }],
    });
    await db
      .update(s.transactions)
      .set({ source: "bank", externalId: "b1", connectionAccountId: source.id })
      .where(eq(s.transactions.id, other.value.id));
    await db.update(s.accounts).set({ closed: true }).where(eq(s.accounts.id, old));
    await expect(joinSame(ctx, { transactionId: other.value.id, sameAsId: out })).rejects.toMatchObject(closedError);
  });

  it("refuses an undo or redo that would change its balance, until it's reopened", async () => {
    const { ctx, planId, old } = await withOldAccount();
    const extra = await createTransaction(ctx, {
      accountId: old,
      date: "2026-12-11",
      lines: [{ categoryId: null, amount: cents(-900) }],
    });
    const deleted = await deleteTransaction(ctx, extra.value.id);
    await updateAccount(ctx, old, close);
    await expect(undoActivity(ctx, deleted.activityId)).rejects.toMatchObject(closedError);
    await updateAccount(ctx, old, reopen);
    await undoActivity(ctx, deleted.activityId);
    expect(await balanceOf(old)).toBe(-900);

    await db.update(s.accounts).set({ closed: true }).where(eq(s.accounts.id, old));
    await expect(redoActivity(ctx, deleted.activityId)).rejects.toMatchObject(closedError);
    await expectConsistent(planId);
  });
});

describe("closing an account again by redo or undo", () => {
  const spend = (ctx: WriteContext, accountId: string) =>
    createTransaction(ctx, { accountId, date: "2026-12-11", lines: [{ categoryId: null, amount: cents(-900) }] });
  const closedNow = async (id: string) => (await db.query.accounts.findFirst({ where: eq(s.accounts.id, id) }))!.closed;

  it("refuses to redo a closing once there's money in it, as closing it does", async () => {
    const { ctx, planId, old } = await withOldAccount();
    const closing = await updateAccount(ctx, old, close);
    await undoActivity(ctx, closing.activityId);
    const extra = await spend(ctx, old);
    const refusal = {
      code: "balance_not_zero",
      message:
        "Old chequing has a balance of −$9.00. Move the money out or record a final transaction to bring Old chequing to $0.00, then close it.",
    };
    await expect(updateAccount(ctx, old, close)).rejects.toMatchObject(refusal);
    await expect(redoActivity(ctx, closing.activityId)).rejects.toMatchObject(refusal);
    expect(await closedNow(old)).toBe(false);

    await deleteTransaction(ctx, extra.value.id);
    await redoActivity(ctx, closing.activityId);
    expect(await closedNow(old)).toBe(true);
    await expectConsistent(planId);
  });

  it("refuses to undo a reopening once there's money in it", async () => {
    const { ctx, planId, old } = await withOldAccount();
    await updateAccount(ctx, old, close);
    const reopening = await updateAccount(ctx, old, reopen);
    const extra = await spend(ctx, old);
    await expect(undoActivity(ctx, reopening.activityId)).rejects.toMatchObject({ code: "balance_not_zero" });
    expect(await closedNow(old)).toBe(false);

    await deleteTransaction(ctx, extra.value.id);
    await undoActivity(ctx, reopening.activityId);
    expect(await closedNow(old)).toBe(true);
    await expectConsistent(planId);
  });

  it("refuses either once a scheduled transaction uses it, from its other side too", async () => {
    const { ctx, chequing, old } = await withOldAccount();
    const closing = await updateAccount(ctx, old, close);
    await undoActivity(ctx, closing.activityId);
    const schedule = () =>
      createScheduled(ctx, {
        accountId: chequing,
        transferAccountId: old,
        frequency: "monthly",
        date: "2026-12-20",
        lines: [{ categoryId: null, amount: cents(-900) }],
      });
    const scheduled = await schedule();
    await expect(redoActivity(ctx, closing.activityId)).rejects.toMatchObject({ code: "has_scheduled" });
    await deleteScheduled(ctx, scheduled.value.id);

    await redoActivity(ctx, closing.activityId);
    const reopening = await updateAccount(ctx, old, reopen);
    await schedule();
    await expect(undoActivity(ctx, reopening.activityId)).rejects.toMatchObject({ code: "has_scheduled" });
  });
});

describe("a closed account's scheduled transactions", () => {
  const schedule = (accountId: string, transferAccountId: string | null = null) => ({
    accountId,
    transferAccountId,
    frequency: "monthly" as const,
    date: "2026-12-20",
    lines: [{ categoryId: null, amount: cents(-900) }],
  });
  const isScheduled = async (id: string) =>
    (await db.query.scheduledTransactions.findFirst({ where: eq(s.scheduledTransactions.id, id) }))?.deletedAt === null;

  it("refuses to undo deleting one until it's reopened, from its other side too", async () => {
    const { ctx, chequing, old } = await withOldAccount();
    for (const input of [schedule(old), schedule(chequing, old)]) {
      const { id } = (await createScheduled(ctx, input)).value;
      const deleted = await deleteScheduled(ctx, id);
      await updateAccount(ctx, old, close);
      await expect(undoActivity(ctx, deleted.activityId)).rejects.toMatchObject(closedError);
      expect(await isScheduled(id)).toBe(false);

      await updateAccount(ctx, old, reopen);
      await undoActivity(ctx, deleted.activityId);
      expect(await isScheduled(id)).toBe(true);
      await deleteScheduled(ctx, id);
    }
  });

  it("refuses to redo scheduling one", async () => {
    const { ctx, old } = await withOldAccount();
    const scheduled = await createScheduled(ctx, schedule(old));
    await undoActivity(ctx, scheduled.activityId);
    await updateAccount(ctx, old, close);
    await expect(redoActivity(ctx, scheduled.activityId)).rejects.toMatchObject(closedError);
    expect(await isScheduled(scheduled.value.id)).toBe(false);
  });

  it("refuses to undo moving one out of it, but not to redo that", async () => {
    const { ctx, chequing, old } = await withOldAccount();
    const { id } = (await createScheduled(ctx, schedule(old))).value;
    const moved = await updateScheduled(ctx, id, schedule(chequing));
    await updateAccount(ctx, old, close);
    await expect(undoActivity(ctx, moved.activityId)).rejects.toMatchObject(closedError);

    await updateAccount(ctx, old, reopen);
    await undoActivity(ctx, moved.activityId);
    // Closed with one still in it, as an account closed before this was refused can be.
    await db.update(s.accounts).set({ closed: true }).where(eq(s.accounts.id, old));
    await redoActivity(ctx, moved.activityId);
    expect(await db.query.scheduledTransactions.findFirst({ where: eq(s.scheduledTransactions.id, id) })).toMatchObject(
      { accountId: chequing, deletedAt: null },
    );
  });
});
