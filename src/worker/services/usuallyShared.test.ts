import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { approvals } from "../queries/approvals";
import { db, setup, sharingSetup, TODAY, txn } from "../test/bankPlan";
import { applyBankPage } from "./bankSync";
import { createTransaction } from "./transactions";

describe("usually shared", () => {
  /** The payees waiting to be approved that are said to be usually shared. */
  const suggested = async (planId: string) =>
    (await approvals(db, planId, { today: TODAY })).transactions.flatMap((t) => (t.suggestedShared ? [t.payee] : []));

  it("is said of a payee whose latest transactions were mostly shared, and shares nothing itself", async () => {
    const { ctx, planId, chequing, groceries, sync } = await sharingSetup();
    const spend = (payee: string, date: string, shared: boolean) =>
      createTransaction(ctx, {
        accountId: chequing,
        date,
        payee,
        lines: [{ categoryId: groceries, amount: cents(-1000) }],
        shared,
      });
    await spend("Save-On-Foods", "2026-11-02", true);
    await spend("Save-On-Foods", "2026-11-09", true);
    await spend("Save-On-Foods", "2026-11-16", false);
    await spend("Netflix", "2026-11-02", true);
    await applyBankPage(sync, {
      added: [txn("a"), txn("n", { description: "NETFLIX.COM", merchantName: "Netflix", amount: -1999 })],
      nextCursor: "c1",
    });
    expect(await suggested(planId)).toEqual(["Save-On-Foods"]);
    const lines = await db
      .select({ id: s.sharedItems.id })
      .from(s.sharedItems)
      .innerJoin(s.transactionLines, eq(s.transactionLines.id, s.sharedItems.lineId))
      .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
      .where(and(eq(s.transactions.planId, planId), eq(s.transactions.needsReview, true)));
    expect(lines).toHaveLength(0);
  });

  it("isn't said in a plan that doesn't share", async () => {
    const { planId, sync } = await setup();
    await applyBankPage(sync, { added: [txn("a")], nextCursor: "c1" });
    expect(await suggested(planId)).toEqual([]);
  });
});
