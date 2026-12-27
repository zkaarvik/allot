import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { approvals } from "../queries/approvals";
import { db, expectConsistent, NOW, setup, TODAY, txn } from "../test/bankPlan";
import { applyBankPage } from "./bankSync";
import { createTransaction, updateTransaction } from "./transactions";
import { undoActivity } from "./undo";
import type { WriteContext } from "./write";

const SQUARE = { description: "SQ *BLUEBIRD CAFE VANCOUVER BC", merchantName: undefined, amount: -900 };

const waitingIn = async (planId: string) => (await approvals(db, planId, { today: TODAY })).transactions;
const rowOf = async (planId: string, externalId: string) =>
  (await db.query.transactions.findFirst({
    where: and(eq(s.transactions.planId, planId), eq(s.transactions.externalId, externalId)),
  }))!;
const payeeOf = async (planId: string, externalId: string) => {
  const { payeeId } = await rowOf(planId, externalId);
  return payeeId && (await db.query.payees.findFirst({ where: eq(s.payees.id, payeeId) }))!.name;
};
/** Changes only the payee of a bank transaction. */
async function rename(ctx: WriteContext, externalId: string, payee: string) {
  const t = await rowOf(ctx.planId, externalId);
  const lines = await db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, t.id));
  return updateTransaction(ctx, t.id, {
    accountId: t.accountId,
    date: t.date,
    payee,
    lines: lines.map((l) => ({ id: l.id, categoryId: l.categoryId, amount: cents(l.amount) })),
  });
}

describe("remembered payees", () => {
  it("give the next transaction the payee, and the others waiting too, with Undo", async () => {
    const { ctx, planId, sync } = await setup();
    await applyBankPage(sync, {
      added: [txn("a", SQUARE), txn("b", { ...SQUARE, date: "2026-12-11" }), txn("c")],
      nextCursor: "c1",
    });
    expect(await payeeOf(planId, "a")).toBe("Bluebird Cafe");
    const result = await rename(ctx, "a", "Bluebird");
    expect(result.summary).toContain("and the payee of 1 other to approve");
    expect(await payeeOf(planId, "b")).toBe("Bluebird");
    expect(await payeeOf(planId, "c")).toBe("Save-On-Foods");

    await undoActivity({ db, user: ctx.user, now: NOW }, result.activityId);
    expect(await payeeOf(planId, "a")).toBe("Bluebird Cafe");
    expect(await payeeOf(planId, "b")).toBe("Bluebird Cafe");
    expect(await db.select().from(s.payeeNames).where(eq(s.payeeNames.planId, planId))).toHaveLength(0);

    await rename(ctx, "a", "Bluebird");
    await applyBankPage(sync, { added: [txn("d", { ...SQUARE, date: "2026-12-12" })], nextCursor: "c2" });
    expect(await payeeOf(planId, "d")).toBe("Bluebird");
    expect((await waitingIn(planId)).find((t) => t.payee === "Bluebird")).toBeDefined();
    await expectConsistent(planId);
  });

  it("follow the last change, back to the bank's name too, and leave approved ones alone", async () => {
    const { ctx, planId, sync } = await setup();
    await applyBankPage(sync, { added: [txn("a"), txn("b", { date: "2026-12-11" })], nextCursor: "c1" });
    await db
      .update(s.transactions)
      .set({ needsReview: false })
      .where(and(eq(s.transactions.planId, planId), eq(s.transactions.externalId, "b")));
    await rename(ctx, "a", "Groceries shop");
    expect(await payeeOf(planId, "b")).toBe("Save-On-Foods");
    await rename(ctx, "a", "Save-On-Foods");
    await applyBankPage(sync, { added: [txn("c", { date: "2026-12-12" })], nextCursor: "c2" });
    expect(await payeeOf(planId, "c")).toBe("Save-On-Foods");
  });

  it("aren't kept for a name that could be anyone's, or without a bank's text", async () => {
    const { ctx, planId, chequing, groceries, sync } = await setup();
    const sent = { description: "INTERAC E-TRANSFER SENT", merchantName: undefined };
    await applyBankPage(sync, {
      added: [txn("a", sent), txn("b", { ...sent, date: "2026-12-11" })],
      nextCursor: "c1",
    });
    await rename(ctx, "a", "Dog walker");
    expect(await payeeOf(planId, "b")).toBe("Interac e-Transfer sent");
    const lines = [{ categoryId: groceries, amount: cents(-1000) }];
    const typed = await createTransaction(ctx, { accountId: chequing, date: "2026-12-10", payee: "Market", lines });
    await updateTransaction(ctx, typed.value.id, { accountId: chequing, date: "2026-12-10", payee: "Shop", lines });
    expect(await db.select().from(s.payeeNames).where(eq(s.payeeNames.planId, planId))).toHaveLength(0);
  });

  it("match what was entered by hand", async () => {
    const { ctx, planId, chequing, groceries, sync } = await setup();
    await applyBankPage(sync, { added: [txn("a", SQUARE)], nextCursor: "c1" });
    await rename(ctx, "a", "Corner lunch");
    await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-12-12",
      payee: "Corner lunch",
      lines: [{ categoryId: groceries, amount: cents(-1200) }],
    });
    expect(
      await applyBankPage(sync, {
        added: [txn("b", { ...SQUARE, date: "2026-12-12", amount: -1200 })],
        nextCursor: "c2",
      }),
    ).toMatchObject({ matched: 1, inserted: 0 });
    await expectConsistent(planId);
  });

  it("refuse to undo adding a payee that the bank's transactions have been given since", async () => {
    const { ctx, planId, sync } = await setup();
    await applyBankPage(sync, { added: [txn("a", SQUARE)], nextCursor: "c1" });
    const result = await rename(ctx, "a", "Bluebird");
    await applyBankPage(sync, { added: [txn("b", { ...SQUARE, date: "2026-12-12" })], nextCursor: "c2" });
    await expect(undoActivity({ db, user: ctx.user, now: NOW }, result.activityId)).rejects.toMatchObject({
      code: "undo_conflict",
    });
    expect(await payeeOf(planId, "a")).toBe("Bluebird");
  });

  it("start with the payees that rules gave", async () => {
    const { planId } = await setup();
    const migration = env.TEST_MIGRATIONS.find((m) => m.name.startsWith("0003"))!;
    const copy = migration.queries.find((q) => q.includes("INSERT OR IGNORE"))!;
    const payee = async (name: string) => {
      const id = ulid();
      await db.insert(s.payees).values({ id, planId, name });
      return id;
    };
    const [whole, part] = [await payee("Whole"), await payee("Part")];
    const rule = (match: s.PayeeRule["match"], pattern: string, payeeId: string | null) =>
      db.insert(s.payeeRules).values({ id: ulid(), planId, match, pattern, payeeId });
    await rule("contains", "bluebird cafe", part);
    await rule("exact", "bluebird cafe", whole);
    await rule("contains", "earls", part);
    await rule("contains", "sq", part);
    await rule("starts_with", "tim", part);
    await rule("exact", "costco", null);
    await env.DB.prepare(copy).run();
    const names = await db.select().from(s.payeeNames).where(eq(s.payeeNames.planId, planId));
    expect(names.map((n) => [n.bankName, n.payeeId]).sort()).toEqual([
      ["bluebird cafe", whole],
      ["earls", part],
    ]);
  });
});
