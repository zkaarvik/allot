import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { expect, it } from "vitest";
import * as s from "../../db/schema";
import { approvals } from "../queries/approvals";
import { cents } from "../../domain/money";
import { db, sharingSetup, TODAY, txn } from "../test/bankPlan";
import { applyBankPage } from "./bankSync";
import { shareLines } from "./sharedItems";
import { updateTransaction } from "./transactions";
import { undoActivity } from "./undo";

it("a shared line follows the bank's new amount, and goes with a transaction the bank removes", async () => {
  const { ctx, planId, groceries, sharedGroceries, sync } = await sharingSetup();
  await applyBankPage(sync, {
    added: [txn("a", { pending: true }), txn("b", { amount: -1000, pending: true })],
    nextCursor: "c1",
  });
  const waiting = async () => (await approvals(db, planId, { today: TODAY })).transactions;
  await db.update(s.transactionLines).set({ categoryId: groceries }).where(eq(s.transactionLines.planId, planId));
  await shareLines(ctx, { lineIds: (await waiting()).flatMap((t) => t.lines.map((l) => l.id)) });
  expect((await waiting()).find((t) => t.amount === -4217)!.lines[0]!.shared).toMatchObject({
    state: "to_share",
    sharedAmount: 4217,
    payerShareBps: 6000,
    sharedCategoryId: sharedGroceries,
  });

  await applyBankPage(sync, {
    added: [],
    modified: [txn("a", { amount: -5000, pending: true })],
    removed: [{ providerTxnId: "b" }],
    nextCursor: "c2",
  });
  expect((await waiting()).find((t) => t.amount === -5000)!.lines[0]!.shared).toMatchObject({ sharedAmount: 5000 });
  const items = await db
    .select()
    .from(s.sharedItems)
    .innerJoin(s.transactionLines, eq(s.transactionLines.id, s.sharedItems.lineId))
    .where(eq(s.transactionLines.planId, planId));
  expect(items).toHaveLength(1);
});

it("a settled line whose amount the bank changed can be edited, but not given another amount", async () => {
  const { ctx, planId, chequing, groceries, dining, sharedGroceries, pairId, sync } = await sharingSetup();
  await applyBankPage(sync, { added: [txn("a", { amount: -5000, pending: true })], nextCursor: "c1" });
  const purchase = (await approvals(db, planId, { today: TODAY })).transactions[0]!;
  const transactionId = purchase.id;
  const lineId = purchase.lines[0]!.id;
  const line = async () => (await db.query.transactionLines.findFirst({ where: eq(s.transactionLines.id, lineId) }))!;
  const item = () => db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, lineId) });
  await db.update(s.transactionLines).set({ categoryId: groceries }).where(eq(s.transactionLines.id, lineId));
  await shareLines(ctx, { lineIds: [lineId], sharedAmount: 4000 });
  const tabId = ulid();
  await db.insert(s.tabs).values({ id: tabId, sharingPairId: pairId, name: "Everyday expenses", status: "closed" });
  await db.update(s.sharedItems).set({ tabId }).where(eq(s.sharedItems.lineId, lineId));
  const settled = await item();
  expect(settled).toMatchObject({ originalAmount: 5000, sharedAmount: 4000, sharedCategoryId: sharedGroceries });

  await applyBankPage(sync, { added: [], modified: [txn("a", { amount: -5500, pending: true })], nextCursor: "c2" });
  expect((await line()).amount).toBe(-5500);

  const edit = (amount: number, memo: string) =>
    updateTransaction(ctx, transactionId, {
      accountId: chequing,
      date: "2026-12-11",
      payee: "Save-On",
      memo,
      lines: [{ id: lineId, categoryId: dining, amount: cents(amount) }],
    });
  const memo = async () =>
    (await db.query.transactions.findFirst({ where: eq(s.transactions.id, transactionId) }))!.memo;

  await expect(edit(-6000, "Party")).rejects.toMatchObject({ code: "shared_settled" });
  const { activityId } = await edit(-5500, "Party");
  expect(await memo()).toBe("Party");
  expect((await line()).amount).toBe(-5500);
  // What was settled stays as it was.
  expect(await item()).toEqual(settled);

  await undoActivity(ctx, activityId);
  expect(await memo()).not.toBe("Party");
  expect(await item()).toEqual(settled);

  // The amount it was settled at is always allowed.
  await edit(-5000, "Party");
  expect((await line()).amount).toBe(-5000);
  expect(await item()).toEqual(settled);
});
