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
import { createTransaction, createTransfer, deleteTransaction, setCleared } from "./transactions";
import { redoActivity, undoActivity } from "./undo";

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
