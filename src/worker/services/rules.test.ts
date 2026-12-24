import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { approvals } from "../queries/approvals";
import { applyBankPage } from "./bankSync";
import { createTransaction, createTransfer } from "./transactions";
import { createRule, deleteRule, rulesFromHistory, updateRule } from "./rules";
import { undoActivity } from "./undo";
import { db, expectConsistent, NOW, setup, TODAY, txn } from "../test/bankPlan";

describe("payee rules", () => {
  it("name and categorize new bank transactions, which still wait to be approved", async () => {
    const { ctx, planId, chequing, rrsp, dining, sync } = await setup();
    await createRule(ctx, { match: "contains", pattern: "Tim  Hortons", payee: "Tims", categoryId: dining });
    await applyBankPage(sync, {
      added: [
        txn("a", { description: "TIM HORTONS #2241", merchantName: undefined, amount: -425 }),
        txn("b", { description: "SAVE ON FOODS #905 NEW WESTMINSTER", merchantName: undefined }),
        txn("r", {
          providerAccountId: "td-rrsp",
          description: "TIM HORTONS DIVIDEND",
          merchantName: undefined,
          amount: 900,
        }),
      ],
      nextCursor: "c1",
    });
    const waiting = await approvals(db, planId, { today: TODAY });
    const tims = waiting.transactions.find((t) => t.amount === -425)!;
    expect(tims).toMatchObject({ payee: "Tims", needsCategory: false, needsReview: true, accountId: chequing });
    expect(tims.lines[0]?.categoryId).toBe(dining);
    expect(tims.ruleId).not.toBeNull();
    // No rule: the bank's text is cleaned.
    expect(waiting.transactions.find((t) => t.amount === -4217)).toMatchObject({
      payee: "Save On Foods",
      ruleId: null,
    });
    // A tracking account's transactions take no category.
    expect(waiting.transactions.find((t) => t.accountId === rrsp)!.lines[0]?.categoryId).toBeNull();
    await expectConsistent(planId);
  });

  it("are used on the transactions already waiting when they're added, with Undo", async () => {
    const { ctx, planId, groceries, sync } = await setup();
    await applyBankPage(sync, {
      added: [
        txn("a"),
        txn("b", { date: "2026-12-11" }),
        txn("c", { merchantName: "Netflix", description: "NETFLIX.COM" }),
      ],
      nextCursor: "c1",
    });
    const result = await createRule(ctx, { match: "contains", pattern: "save on foods", categoryId: groceries });
    expect(result.summary).toBe(
      'Added a rule for bank text that contains "save on foods", and used it on 2 transactions to approve',
    );
    let waiting = await approvals(db, planId, { today: TODAY });
    expect(waiting.transactions.filter((t) => !t.needsCategory)).toHaveLength(2);
    await expectConsistent(planId);

    await undoActivity({ db, user: ctx.user, now: NOW }, result.activityId);
    waiting = await approvals(db, planId, { today: TODAY });
    expect(waiting.transactions.filter((t) => !t.needsCategory)).toHaveLength(0);
    expect(await db.query.payeeRules.findMany({ where: eq(s.payeeRules.planId, planId) })).toHaveLength(0);
    await expectConsistent(planId);
  });

  it("refuse a duplicate or an empty rule, and can be changed and removed", async () => {
    const { ctx, planId, groceries, dining } = await setup();
    const made = await createRule(ctx, { match: "contains", pattern: "save on foods", categoryId: groceries });
    await expect(
      createRule(ctx, { match: "contains", pattern: "SAVE ON  FOODS", categoryId: dining }),
    ).rejects.toMatchObject({ code: "rule_exists" });
    await expect(createRule(ctx, { match: "exact", pattern: "costco" })).rejects.toMatchObject({ code: "rule_empty" });
    await expect(createRule(ctx, { match: "exact", pattern: "  ", categoryId: dining })).rejects.toMatchObject({
      code: "pattern_required",
    });

    await updateRule(ctx, made.value.rule.id, {
      match: "starts_with",
      pattern: "save on",
      payee: "Save-On-Foods",
      categoryId: groceries,
    });
    const rule = await db.query.payeeRules.findFirst({ where: eq(s.payeeRules.planId, planId) });
    expect(rule).toMatchObject({ match: "starts_with", pattern: "save on" });
    expect(rule?.payeeId).not.toBeNull();
    await deleteRule(ctx, made.value.rule.id);
    expect(await db.query.payeeRules.findMany({ where: eq(s.payeeRules.planId, planId) })).toHaveLength(0);
  });

  it("are made from history: each payee's usual category, for payees used more than once", async () => {
    const { ctx, planId, chequing, visa, groceries, dining, sync } = await setup();
    for (const [date, payee, categoryId] of [
      ["2026-11-02", "Save-On-Foods", groceries],
      ["2026-11-09", "Save-On-Foods", groceries],
      ["2026-11-16", "Save-On-Foods", dining],
      ["2026-11-05", "Once Only", dining],
    ] as const) {
      await createTransaction(ctx, { accountId: chequing, date, payee, lines: [{ categoryId, amount: cents(-1000) }] });
    }
    await createTransfer(ctx, { fromAccountId: chequing, toAccountId: visa, amount: cents(5000), date: "2026-11-20" });

    const result = await rulesFromHistory(ctx);
    expect(result.value).toEqual({ made: 1, more: false });
    expect(await db.query.payeeRules.findMany({ where: eq(s.payeeRules.planId, planId) })).toEqual([
      expect.objectContaining({ match: "exact", pattern: "save-on-foods", categoryId: groceries, payeeId: null }),
    ]);
    await expect(rulesFromHistory(ctx)).rejects.toMatchObject({ code: "no_new_rules" });

    await applyBankPage(sync, { added: [txn("a")], nextCursor: "c1" });
    const waiting = await approvals(db, planId, { today: TODAY });
    expect(waiting.transactions[0]).toMatchObject({ payee: "Save-On-Foods", needsCategory: false });
  });
});

describe("shared payee rules", () => {
  /** The plan from `setup`, sharing with a second plan at 60% for itself, Groceries mapped to a shared Groceries. */
  async function sharingSetup() {
    const base = await setup();
    const plan = await db.query.plans.findFirst({ where: eq(s.plans.id, base.planId) });
    const otherId = ulid();
    const pairId = ulid();
    const sharedGroceries = ulid();
    await db.batch([
      db
        .insert(s.plans)
        .values({ id: otherId, householdId: plan!.householdId, name: "Riley's plan", personName: "Riley" }),
      db.insert(s.sharingPairs).values({
        id: pairId,
        householdId: plan!.householdId,
        planAId: base.planId,
        planBId: otherId,
        usualSplitPlanId: base.planId,
        usualSplitBps: 6000,
      }),
      db.insert(s.sharedCategories).values({ id: sharedGroceries, householdId: plan!.householdId, name: "Groceries" }),
      db
        .insert(s.sharedCategoryMappings)
        .values({ planId: base.planId, kind: "import", categoryId: base.groceries, sharedCategoryId: sharedGroceries }),
    ]);
    return { ...base, pairId, sharedGroceries };
  }

  const itemOf = async (planId: string, amount: number) => {
    const waiting = await approvals(db, planId, { today: TODAY });
    return waiting.transactions.find((t) => t.amount === amount)!.lines[0]!.shared;
  };

  it("tick new bank transactions as shared, at the rule's split or the usual one", async () => {
    const { ctx, planId, groceries, sharedGroceries, sync } = await sharingSetup();
    await createRule(ctx, { match: "contains", pattern: "save on foods", categoryId: groceries, shared: true });
    await createRule(ctx, { match: "contains", pattern: "netflix", shared: true, shareBps: 0 });
    await applyBankPage(sync, {
      added: [txn("a"), txn("n", { description: "NETFLIX.COM", merchantName: "Netflix", amount: -1999 })],
      nextCursor: "c1",
    });
    expect(await itemOf(planId, -4217)).toMatchObject({
      state: "to_share",
      sharedAmount: 4217,
      payerShareBps: 6000,
      sharedCategoryId: sharedGroceries,
    });
    // No category, so no shared category yet.
    expect(await itemOf(planId, -1999)).toMatchObject({ payerShareBps: 0, sharedCategoryId: null });
    await expectConsistent(planId);
  });

  it("are used on what's already waiting, and refused without a sharing pair", async () => {
    const { ctx, planId, sync } = await sharingSetup();
    await applyBankPage(sync, { added: [txn("a")], nextCursor: "c1" });
    const result = await createRule(ctx, { match: "contains", pattern: "save on foods", shared: true });
    expect(result.value.usedOn).toBe(1);
    expect(await itemOf(planId, -4217)).toMatchObject({ state: "to_share", sharedAmount: 4217 });
    await undoActivity(ctx, result.activityId);
    expect(await itemOf(planId, -4217)).toBeNull();

    const alone = await setup();
    await expect(createRule(alone.ctx, { match: "contains", pattern: "x", shared: true })).rejects.toMatchObject({
      code: "not_sharing",
    });
  });

  it("follow the bank's new amount, and go with a transaction the bank removes", async () => {
    const { ctx, planId, sync } = await sharingSetup();
    await createRule(ctx, { match: "contains", pattern: "save on foods", shared: true });
    await applyBankPage(sync, {
      added: [txn("a", { pending: true }), txn("b", { amount: -1000, pending: true })],
      nextCursor: "c1",
    });
    await applyBankPage(sync, {
      added: [],
      modified: [txn("a", { amount: -5000, pending: true })],
      removed: [{ providerTxnId: "b" }],
      nextCursor: "c2",
    });
    expect(await itemOf(planId, -5000)).toMatchObject({ sharedAmount: 5000 });
    const items = await db
      .select()
      .from(s.sharedItems)
      .innerJoin(s.transactionLines, eq(s.transactionLines.id, s.sharedItems.lineId))
      .where(eq(s.transactionLines.planId, planId));
    expect(items).toHaveLength(1);
    await expectConsistent(planId);
  });
});
