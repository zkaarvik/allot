import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import type { BankTxn } from "../../domain/bank/types";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { createAccount } from "./accounts";
import { applyBankPage } from "./bankSync";
import { createCategory, createGroup } from "./categories";
import { createTransaction, updateTransaction } from "./transactions";
import { accountTotalsStatement, rebuildStatements } from "./totals";
import type { WriteContext } from "./write";

const db = drizzle(env.DB, { schema: s });

/** 1 p.m. on Dec 15, 2026 in Vancouver. */
const NOW = Date.UTC(2026, 11, 15, 21);

/** A plan with Scotiabank chequing fed by a Fake bank account from Dec 1 (made-up data). */
async function setup(options: { activeFrom?: string } = {}) {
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
  const groceries = (await createCategory(ctx, { groupId: group.id, name: "Groceries" })).value.id;
  const chequing = (
    await createAccount(ctx, {
      name: "Scotiabank chequing",
      kind: "chequing",
      startingBalance: cents(100_000),
      date: "2026-11-01",
    })
  ).value.id;

  const connectionId = ulid();
  const connectionAccountId = ulid();
  await db.batch([
    db.insert(s.connections).values({
      id: connectionId,
      planId,
      provider: "fake",
      providerItemId: `item-${connectionId}`,
      institutionName: "TD",
    }),
    db.insert(s.connectionAccounts).values({
      id: connectionAccountId,
      connectionId,
      providerAccountId: "scotia-chq",
      name: "Scotiabank Chequing",
      mask: "4021",
    }),
    db
      .insert(s.accountSources)
      .values({ id: ulid(), accountId: chequing, connectionAccountId, activeFrom: options.activeFrom ?? "2026-12-01" }),
  ]);
  const sync = { db, connectionId, now: NOW };
  return { ctx, planId, chequing, groceries, connectionId, connectionAccountId, sync };
}

const txn = (providerTxnId: string, over: Partial<BankTxn> = {}): BankTxn => ({
  providerTxnId,
  providerAccountId: "scotia-chq",
  date: "2026-12-10",
  amount: -4217,
  description: "SAVE ON FOODS #912",
  merchantName: "Save-On-Foods",
  pending: false,
  ...over,
});

async function rowsIn(accountId: string) {
  return db.query.transactions.findMany({
    where: eq(s.transactions.accountId, accountId),
    orderBy: s.transactions.date,
  });
}

async function linesOf(transactionId: string) {
  return db.query.transactionLines.findMany({ where: eq(s.transactionLines.transactionId, transactionId) });
}

async function expectConsistent(planId: string) {
  expect(await rebuildStatements(db, planId, "2026-12")).toHaveLength(0);
}

describe("applyBankPage", () => {
  it("adds new transactions to approve, with a payee, and saves the cursor in the same batch", async () => {
    const { planId, chequing, connectionId, sync } = await setup();
    const result = await applyBankPage(sync, {
      added: [txn("a"), txn("b", { amount: 250_000, description: "PAYROLL ACME", merchantName: undefined })],
      nextCursor: "c1",
    });
    expect(result).toMatchObject({ inserted: 2, skipped: 0 });

    const rows = (await rowsIn(chequing)).filter((r) => r.source === "bank");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      needsReview: true,
      status: "posted",
      cleared: "cleared",
      externalId: "a",
      payeeRaw: "SAVE ON FOODS #912",
    });
    const payee = await db.query.payees.findFirst({ where: eq(s.payees.id, rows[0]!.payeeId!) });
    expect(payee?.name).toBe("Save-On-Foods");
    expect((await linesOf(rows[0]!.id))[0]).toMatchObject({ categoryId: null, amount: -4217, month: "2026-12" });

    const connection = await db.query.connections.findFirst({ where: eq(s.connections.id, connectionId) });
    expect(connection).toMatchObject({ cursor: "c1", lastSyncedAt: NOW });
    const entry = await db.query.activityLog.findFirst({ where: eq(s.activityLog.id, result.activityId!) });
    expect(entry).toMatchObject({
      action: "bank.sync",
      summary: "TD: 2 new transactions",
      undoable: false,
      actorUserId: null,
    });
    await expectConsistent(planId);
  });

  it("adds nothing when the same page comes again, and writes no activity", async () => {
    const { chequing, sync } = await setup();
    await applyBankPage(sync, { added: [txn("a"), txn("b")] });
    const again = await applyBankPage(sync, { added: [txn("a"), txn("b")], nextCursor: "c2" });
    expect(again).toMatchObject({ inserted: 0, skipped: 2, activityId: null });
    expect((await rowsIn(chequing)).filter((r) => r.source === "bank")).toHaveLength(2);
  });

  it("applies a full page from a link that feeds many accounts, and adds nothing when it comes again", async () => {
    const { ctx, planId, connectionId, sync } = await setup();
    const feeds = ["scotia-chq"];
    for (let i = 1; i <= 7; i++) {
      const accountId = (
        await createAccount(ctx, {
          name: `Savings ${i}`,
          kind: "savings",
          startingBalance: cents(0),
          date: "2026-11-01",
        })
      ).value.id;
      const [connectionAccountId, providerAccountId] = [ulid(), `savings-${i}`];
      await db.batch([
        db
          .insert(s.connectionAccounts)
          .values({ id: connectionAccountId, connectionId, providerAccountId, name: `Savings ${i}` }),
        db.insert(s.accountSources).values({ id: ulid(), accountId, connectionAccountId, activeFrom: "2026-12-01" }),
      ]);
      feeds.push(providerAccountId);
    }
    const added = Array.from({ length: 100 }, (_, i) =>
      txn(`t${i}`, { providerAccountId: feeds[i % feeds.length]!, amount: -1000 - i }),
    );
    expect(await applyBankPage(sync, { added, nextCursor: "c1" })).toMatchObject({ inserted: 100, skipped: 0 });
    expect(await applyBankPage(sync, { added, nextCursor: "c2" })).toMatchObject({ inserted: 0, activityId: null });
    await expectConsistent(planId);
  });

  it("posts a pending transaction in place, keeping its category and memo", async () => {
    const { ctx, planId, chequing, groceries, sync } = await setup();
    await applyBankPage(sync, { added: [txn("p1", { pending: true, amount: -3000 })] });
    const pending = (await rowsIn(chequing)).find((r) => r.externalId === "p1")!;
    expect(pending).toMatchObject({ status: "pending", cleared: "uncleared" });
    await updateTransaction(ctx, pending.id, {
      accountId: chequing,
      date: pending.date,
      payee: "Save-On-Foods",
      memo: "Party food",
      lines: [{ categoryId: groceries, amount: cents(-3000) }],
    });

    const result = await applyBankPage(sync, {
      added: [txn("posted1", { pendingProviderTxnId: "p1", amount: -3450, date: "2026-12-11" })],
    });
    expect(result).toMatchObject({ posted: 1, inserted: 0 });
    const posted = await db.query.transactions.findFirst({ where: eq(s.transactions.id, pending.id) });
    expect(posted).toMatchObject({
      status: "posted",
      cleared: "cleared",
      amount: -3450,
      date: "2026-12-11",
      externalId: "posted1",
      pendingExternalId: "p1",
      memo: "Party food",
    });
    expect(await linesOf(pending.id)).toMatchObject([{ categoryId: groceries, amount: -3450 }]);
    await expectConsistent(planId);
  });

  it("matches a transaction a person entered, keeping it approved and categorized", async () => {
    const { ctx, planId, chequing, groceries, connectionAccountId, sync } = await setup();
    const entered = (
      await createTransaction(ctx, {
        accountId: chequing,
        date: "2026-12-08",
        payee: "Save-On",
        lines: [{ categoryId: groceries, amount: cents(-4217) }],
      })
    ).value;
    const result = await applyBankPage(sync, { added: [txn("a")] });
    expect(result).toMatchObject({ matched: 1, inserted: 0 });
    const row = await db.query.transactions.findFirst({ where: eq(s.transactions.id, entered.id) });
    expect(row).toMatchObject({
      source: "manual",
      externalId: "a",
      connectionAccountId,
      date: "2026-12-10",
      cleared: "cleared",
      needsReview: false,
    });
    expect(await linesOf(entered.id)).toMatchObject([{ categoryId: groceries, month: "2026-12" }]);
    await expectConsistent(planId);
  });

  it("keeps an entry matched when its pending transaction posts days later without naming it", async () => {
    const { ctx, planId, chequing, groceries, sync } = await setup();
    const entered = (
      await createTransaction(ctx, {
        accountId: chequing,
        date: "2026-12-05",
        payee: "Save-On",
        lines: [{ categoryId: groceries, amount: cents(-4217) }],
      })
    ).value;
    await applyBankPage(sync, { added: [txn("p", { date: "2026-12-05", pending: true })] });
    const posted = txn("a", { date: "2026-12-10", authorizedDate: "2026-12-05" });
    expect(await applyBankPage(sync, { added: [posted], removed: [{ providerTxnId: "p" }] })).toMatchObject({
      matched: 1,
      inserted: 0,
      unmatched: 0,
    });
    expect((await rowsIn(chequing)).filter((r) => r.amount === -4217)).toEqual([
      expect.objectContaining({
        id: entered.id,
        externalId: "a",
        date: "2026-12-10",
        status: "posted",
        cleared: "cleared",
        needsReview: false,
      }),
    ]);
    await expectConsistent(planId);
  });

  it("matches by the purchase's date an entry too early for the posting's", async () => {
    const { ctx, planId, chequing, groceries, sync } = await setup();
    await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-12-02",
      payee: "Save-On",
      lines: [{ categoryId: groceries, amount: cents(-4217) }],
    });
    const posted = txn("a", { date: "2026-12-14", authorizedDate: "2026-12-04" });
    expect(await applyBankPage(sync, { added: [posted] })).toMatchObject({ matched: 1, inserted: 0 });
    await expectConsistent(planId);
  });

  it("removes what the bank created and keeps, unlinked, what it matched", async () => {
    const { ctx, planId, chequing, groceries, sync } = await setup();
    const entered = (
      await createTransaction(ctx, {
        accountId: chequing,
        date: "2026-12-09",
        lines: [{ categoryId: groceries, amount: cents(-1999) }],
      })
    ).value;
    await applyBankPage(sync, { added: [txn("a", { pending: true }), txn("m", { amount: -1999 })] });
    const result = await applyBankPage(sync, { added: [], removed: [{ providerTxnId: "a" }, { providerTxnId: "m" }] });
    expect(result).toMatchObject({ removed: 1, unmatched: 1 });
    expect(result.vanishedPending).toHaveLength(1);

    const rows = await rowsIn(chequing);
    const removed = rows.find((r) => r.externalId === "a");
    expect(removed?.deletedAt).toBe(NOW);
    expect(result.vanishedPending).toEqual([removed?.id]);
    expect(rows.find((r) => r.id === entered.id)).toMatchObject({
      deletedAt: null,
      connectionAccountId: null,
      externalId: null,
      needsReview: true,
    });
    await expectConsistent(planId);
  });

  it("starts two weeks before YNAB's data ends, and matches YNAB's transactions", async () => {
    const { ctx, planId, chequing, sync } = await setup({ activeFrom: "2026-11-01" });
    const userId = ctx.user.id;
    // The account and a transaction as an import would have brought them.
    await db.update(s.accounts).set({ ynabId: "ynab-acc" }).where(eq(s.accounts.id, chequing));
    const [payee] = await db.insert(s.payees).values({ id: ulid(), planId, name: "Save-On-Foods" }).returning();
    const ynabTxn = ulid();
    await db.batch([
      db.insert(s.transactions).values({
        id: ynabTxn,
        planId,
        accountId: chequing,
        date: "2026-12-04",
        amount: -4217,
        payeeId: payee!.id,
        source: "ynab",
        externalId: "ynab-t1",
        cleared: "cleared",
      }),
      db
        .insert(s.transactionLines)
        .values({ id: ulid(), transactionId: ynabTxn, planId, categoryId: null, amount: -4217, month: "2026-12" }),
      db.insert(s.ynabImports).values({
        planId,
        ynabPlanName: "Sam",
        importedAt: NOW,
        importedBy: userId,
        figures: "{}",
        acceptedAt: NOW,
        acceptedBy: userId,
        cutOverDate: "2026-12-17",
      }),
    ]);
    await db.insert(s.planRevisions).values({ planId, revision: 1_000, createdAt: NOW });
    const rebuild = await rebuildStatements(db, planId, "2026-12");
    await db.batch(rebuild as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);

    const result = await applyBankPage(sync, {
      added: [txn("early", { date: "2026-12-02", amount: -100 }), txn("a", { date: "2026-12-06" })],
    });
    expect(result).toMatchObject({ skipped: 1, matched: 1, inserted: 0 });
    expect(await db.query.transactions.findFirst({ where: eq(s.transactions.id, ynabTxn) })).toMatchObject({
      externalId: "a",
      source: "ynab",
      date: "2026-12-06",
    });
    await expectConsistent(planId);
  });

  it("updates a reconciled transaction from the bank, which stays reconciled until its amount changes", async () => {
    const { planId, chequing, sync } = await setup();
    const id = ulid();
    await db.batch([
      db.insert(s.transactions).values({
        id,
        planId,
        accountId: chequing,
        date: "2026-12-04",
        amount: -4217,
        source: "ynab",
        externalId: "ynab-t1",
        cleared: "reconciled",
      }),
      db
        .insert(s.transactionLines)
        .values({ id: ulid(), transactionId: id, planId, categoryId: null, amount: -4217, month: "2026-12" }),
      db.insert(s.planRevisions).values({ planId, revision: 1_000, createdAt: NOW }),
    ]);
    await db.batch((await rebuildStatements(db, planId, "2026-12")) as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
    const row = () => db.query.transactions.findFirst({ where: eq(s.transactions.id, id) });
    expect(await applyBankPage(sync, { added: [txn("p", { date: "2026-12-05", pending: true })] })).toMatchObject({
      matched: 1,
      inserted: 0,
    });
    expect(await row()).toMatchObject({
      externalId: "p",
      date: "2026-12-05",
      amount: -4217,
      status: "pending",
      cleared: "reconciled",
    });
    expect(
      await applyBankPage(sync, {
        added: [txn("a", { date: "2026-12-06", amount: -4300, pendingProviderTxnId: "p" })],
        removed: [{ providerTxnId: "p" }],
      }),
    ).toMatchObject({ posted: 1, inserted: 0 });
    expect(await row()).toMatchObject({
      externalId: "a",
      date: "2026-12-06",
      amount: -4300,
      status: "posted",
      cleared: "cleared",
    });
    await expectConsistent(planId);

    // Reconciled again: a new date keeps it so, a new amount doesn't, and the bank can take it away.
    await db.update(s.transactions).set({ cleared: "reconciled" }).where(eq(s.transactions.id, id));
    await applyBankPage(sync, { added: [], modified: [txn("a", { date: "2026-12-07", amount: -4300 })] });
    expect(await row()).toMatchObject({ date: "2026-12-07", cleared: "reconciled" });
    await applyBankPage(sync, { added: [], modified: [txn("a", { date: "2026-12-07", amount: -4400 })] });
    expect(await row()).toMatchObject({ amount: -4400, cleared: "cleared" });
    await db.update(s.transactions).set({ cleared: "reconciled" }).where(eq(s.transactions.id, id));
    expect(await applyBankPage(sync, { added: [], removed: [{ providerTxnId: "a" }] })).toMatchObject({ unmatched: 1 });
    expect(await row()).toMatchObject({ externalId: null, cleared: "uncleared", needsReview: true, deletedAt: null });
    await expectConsistent(planId);
  });

  it("removes a push batch's pending transactions that its coverage no longer shows, and flags posted ones", async () => {
    const { planId, chequing, sync } = await setup();
    await applyBankPage(sync, {
      added: [txn("p", { pending: true, date: "2026-12-05" }), txn("q", { date: "2026-12-06", amount: -1 })],
    });
    // Approved since; approving changes no monthly totals.
    await db
      .update(s.transactions)
      .set({ needsReview: false })
      .where(and(eq(s.transactions.accountId, chequing), eq(s.transactions.externalId, "q")));
    // Changed outside the app, so the stored balances are worked out again.
    await db.batch([accountTotalsStatement(db, planId)]);
    const result = await applyBankPage(sync, {
      added: [txn("r", { date: "2026-12-07", amount: -2 })],
      coverage: [{ providerAccountId: "scotia-chq", from: "2026-12-01", to: "2026-12-14" }],
    });
    expect(result).toMatchObject({ inserted: 1, removed: 1, flagged: 1 });
    expect(result.vanishedPending).toHaveLength(1);
    const rows = await rowsIn(chequing);
    expect(rows.find((r) => r.externalId === "q")).toMatchObject({ needsReview: true, deletedAt: null });
    await expectConsistent(planId);
  });

  it("reads again when another write lands first, so a purchase entered at that moment is matched, not added twice", async () => {
    const { ctx, planId, chequing, groceries, sync } = await setup();
    // The purchase is entered by hand after the sync has read the plan, just before its first batch.
    let entered: string | null = null;
    let refused = 0;
    const raced = new Proxy(env.DB, {
      get(target, key) {
        if (key === "prepare") return target.prepare.bind(target);
        if (key !== "batch") return Reflect.get(target, key) as unknown;
        return async (statements: D1PreparedStatement[]) => {
          if (entered === null) {
            const input = {
              accountId: chequing,
              date: "2026-12-10",
              payee: "Save-On",
              lines: [{ categoryId: groceries, amount: cents(-4217) }],
            };
            entered = (await createTransaction(ctx, input)).value.id;
          }
          return target.batch(statements).catch((err: unknown) => {
            refused++;
            throw err;
          });
        };
      },
    });
    const result = await applyBankPage({ ...sync, db: drizzle(raced, { schema: s }) }, { added: [txn("a")] });
    expect(refused).toBe(1);
    expect(result).toMatchObject({ matched: 1, inserted: 0 });
    const rows = (await rowsIn(chequing)).filter((r) => r.amount === -4217);
    expect(rows).toEqual([expect.objectContaining({ id: entered, externalId: "a" })]);
    await expectConsistent(planId);
  });
});
