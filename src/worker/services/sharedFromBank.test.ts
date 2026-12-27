import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import * as s from "../../db/schema";
import { approvals } from "../queries/approvals";
import { db, sharingSetup, TODAY, txn } from "../test/bankPlan";
import { applyBankPage } from "./bankSync";
import { shareLines } from "./sharedItems";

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
