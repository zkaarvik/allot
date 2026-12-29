/** Big changes stay within the queries one request may make on Cloudflare's free plan, which local D1 doesn't enforce. */
import { env } from "cloudflare:workers";
import { and, eq, isNull } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import { ulid } from "ulid";
import { expect, it } from "vitest";
import * as s from "../../db/schema";
import { cents } from "../../domain/money";
import { createAccount } from "./accounts";
import { APPROVE_LIMIT, approve } from "./approvals";
import { assign, assignMany, moveMoney } from "./assign";
import { bulkEdit } from "./bulk";
import { createScheduled, enterNow } from "./scheduled";
import { createCategories, deleteCategory } from "./categories";
import { addAllToDefault } from "./settle";
import { settlementPreview, settleTab, undoSettlement } from "./settlements";
import { createPair, createSharedCategories, setMappings, setSettlementAccount } from "./sharing";
import { rebuildStatements } from "./totals";
import {
  createTransaction,
  createTransfer,
  deleteTransaction,
  setCleared,
  updateTransaction,
  updateTransfer,
} from "./transactions";
import { redoActivity, redoInPlan, undoActivity, undoInPlan } from "./undo";
import type { WriteContext } from "./write";

/** Cloudflare's 50, less some for the request's own reads: who is asking, their plan. */
const QUERIES = 45;
const NOW = Date.UTC(2026, 11, 15, 21);
const real = drizzle(env.DB, { schema: s });

/** D1, counting each query. A batch is one, as Cloudflare counts it. */
function counting() {
  const count = { queries: 0 };
  const statement = (of: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(of, {
      get(target, key) {
        if (key === "itself") return target;
        if (key === "bind") return (...values: unknown[]) => statement(target.bind(...values));
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          count.queries++;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  const d1 = new Proxy(env.DB, {
    get(target, key) {
      if (key === "prepare") return (query: string) => statement(target.prepare(query));
      if (key === "batch") {
        return (list: (D1PreparedStatement & { itself: D1PreparedStatement })[]) => {
          count.queries++;
          return target.batch(list.map((p) => p.itself));
        };
      }
      return Reflect.get(target, key) as unknown;
    },
  });
  return { db: drizzle(d1, { schema: s }), count };
}

it("bulk edits, approving, a large split, assigning to every category, deleting a category and undoing each", async () => {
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
  await real.batch([
    real.insert(s.households).values({ id: householdId, name: "Test household" }),
    real.insert(s.plans).values({ id: planId, householdId, name: "Sam's plan", personName: "Sam" }),
    real.insert(s.users).values(user),
  ]);
  const { db, count } = counting();
  let now = NOW;
  const ctx = (): WriteContext => ({ db, user, planId, now: ++now });
  await createCategories(ctx(), {
    groups: [{ name: "Everyday", categories: Array.from({ length: 100 }, (_, i) => `Category ${i}`) }],
  });
  const categories = await real
    .select()
    .from(s.categories)
    .where(and(eq(s.categories.planId, planId), eq(s.categories.role, "spending"), isNull(s.categories.deletedAt)));
  expect(categories.length).toBeGreaterThanOrEqual(APPROVE_LIMIT);
  const [first, second] = categories as [s.Category, s.Category];
  const accountId = (
    await createAccount(ctx(), { name: "Chequing", kind: "chequing", startingBalance: cents(0), date: "2026-11-01" })
  ).value.id;
  const ids = Array.from({ length: 500 }, () => ulid());
  for (let i = 0; i < ids.length; i += 6) {
    const part = ids.slice(i, i + 6);
    await real.batch([
      real
        .insert(s.transactions)
        .values(part.map((id) => ({ id, planId, accountId, date: "2026-11-05", amount: -100, updatedAt: NOW }))),
      real.insert(s.transactionLines).values(
        part.map((id) => ({
          id: ulid(),
          transactionId: id,
          planId,
          categoryId: first.id,
          amount: -100,
          month: "2026-11",
        })),
      ),
    ]);
  }
  // As many as one approval takes, each waiting for a category.
  const waiting = Array.from({ length: APPROVE_LIMIT }, () => ulid());
  for (let i = 0; i < waiting.length; i += 6) {
    const part = waiting.slice(i, i + 6);
    await real.batch([
      real.insert(s.transactions).values(
        part.map((id) => ({
          id,
          planId,
          accountId,
          date: "2026-11-05",
          amount: -100,
          needsReview: true,
          updatedAt: NOW,
        })),
      ),
      real
        .insert(s.transactionLines)
        .values(part.map((id) => ({ id: ulid(), transactionId: id, planId, amount: -100, month: "2026-11" }))),
    ]);
  }
  // Money assigned to both categories in more months than the 100 values a D1 query can hold.
  const months = Array.from(
    { length: 120 },
    (_, i) => `${2017 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`,
  );
  for (const month of months)
    await real
      .insert(s.assignments)
      .values([first, second].map((c) => ({ planId, month, categoryId: c.id, amount: 100 })));
  await real.batch(
    (await rebuildStatements(real, planId, "2026-12")) as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
  );

  const within = async <T>(run: () => Promise<T>) => {
    count.queries = 0;
    const done = await run();
    expect(count.queries).toBeGreaterThan(0);
    expect(count.queries).toBeLessThanOrEqual(QUERIES);
    return done;
  };
  const rows = async () => ({
    transactions: await real
      .select()
      .from(s.transactions)
      .where(eq(s.transactions.planId, planId))
      .orderBy(s.transactions.id),
    lines: await real
      .select()
      .from(s.transactionLines)
      .where(eq(s.transactionLines.planId, planId))
      .orderBy(s.transactionLines.id),
    assignments: await real
      .select()
      .from(s.assignments)
      .where(eq(s.assignments.planId, planId))
      .orderBy(s.assignments.month, s.assignments.categoryId),
    categories: await real.select().from(s.categories).where(eq(s.categories.planId, planId)).orderBy(s.categories.id),
  });

  const changes: (() => Promise<{ activityId: string }>)[] = [
    () => bulkEdit(ctx(), { transactionIds: ids, change: { kind: "cleared", cleared: true } }),
    () => bulkEdit(ctx(), { transactionIds: ids, change: { kind: "categorise", categoryId: second.id } }),
    () => bulkEdit(ctx(), { transactionIds: ids, change: { kind: "delete" } }),
    () =>
      approve(
        ctx(),
        waiting.map((transactionId, i) => ({ transactionId, categoryId: categories[i]!.id })),
      ),
    // The most lines a split can have.
    () =>
      createTransaction(ctx(), {
        accountId,
        date: "2026-12-10",
        lines: categories.slice(0, 50).map((c) => ({ categoryId: c.id, amount: cents(-100) })),
      }),
    () =>
      assignMany(ctx(), {
        month: "2026-12",
        amounts: categories.map((c, i) => ({ categoryId: c.id, amount: cents(100 + i) })),
      }),
    () => deleteCategory(ctx(), first.id, { moveTo: second.id }),
  ];
  for (const change of changes) {
    const before = await rows();
    const { activityId } = await within(change);
    const after = await rows();
    expect(after).not.toEqual(before);
    expect(await rebuildStatements(real, planId, "2026-12")).toEqual([]);
    await within(() => undoActivity({ db, user, now: ++now }, activityId));
    expect(await rows()).toEqual(before);
    expect(await rebuildStatements(real, planId, "2026-12")).toEqual([]);
    await within(() => redoActivity({ db, user, now: ++now }, activityId));
    expect(await rows()).toEqual(after);
    expect(await rebuildStatements(real, planId, "2026-12")).toEqual([]);
    await within(() => undoActivity({ db, user, now: ++now }, activityId));
    expect(await rows()).toEqual(before);
  }
});

/** A new plan, and what counts the trips its writes make to the database, one after another. */
async function planToCount() {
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
  await real.batch([
    real.insert(s.households).values({ id: householdId, name: "Test household" }),
    real.insert(s.plans).values({ id: planId, householdId, name: "Sam's plan", personName: "Sam" }),
    real.insert(s.users).values(user),
  ]);
  const [plan] = await real.select().from(s.plans).where(eq(s.plans.id, planId));
  const { db, count } = counting();
  let now = NOW;
  // As a request has it: the plan is read already.
  const ctx = (): WriteContext => ({
    db,
    user,
    planId,
    scope: { plan: plan!, timeZone: "America/Vancouver" },
    idempotencyKey: ulid(),
    now: ++now,
  });
  const trips = async <T>(run: () => Promise<T>) => {
    count.queries = 0;
    const result = await run();
    return { result, trips: count.queries };
  };
  return { user, planId, ctx, trips };
}

it("assigning, moving money and undoing make few trips to the database, one after another", async () => {
  const { planId, ctx, trips } = await planToCount();
  await createCategories(ctx(), { groups: [{ name: "Everyday", categories: ["Groceries", "Rent"] }] });
  const [first, second] = (await real
    .select()
    .from(s.categories)
    .where(and(eq(s.categories.planId, planId), eq(s.categories.role, "spending")))) as [s.Category, s.Category];
  const month = "2026-12";
  await assign(ctx(), { categoryId: first.id, month, amount: cents(5000) });
  // The revision with what the totals need, the category, the months' figures, and the write.
  const assigned = await trips(() => assign(ctx(), { categoryId: first.id, month, amount: cents(8000) }));
  expect(assigned.trips).toBe(4);
  const moved = await trips(() =>
    moveMoney(ctx(), { fromCategoryId: first.id, toCategoryId: second.id, month, amount: cents(3000) }),
  );
  expect(moved.trips).toBe(4);
  // The change being undone, the revision with that and its rows, the months' figures, and the write.
  const undone = await trips(() => undoInPlan(ctx(), moved.result.activityId));
  expect(undone.trips).toBe(4);
  // It puts something back in a category that had nothing assigned, which mustn't have been deleted since.
  const redone = await trips(() => redoInPlan(ctx(), moved.result.activityId));
  expect(redone.trips).toBe(4);
  await undoInPlan(ctx(), moved.result.activityId);

  const stored = await real.select().from(s.categoryMonths).where(eq(s.categoryMonths.planId, planId));
  expect(stored.map((r) => [r.categoryId, r.assigned])).toEqual([[first.id, 8000]]);
  expect(await rebuildStatements(real, planId, month)).toEqual([]);

  // A request sent again is answered with one.
  const again = ctx();
  await assign(again, { categoryId: first.id, month, amount: cents(9000) });
  const repeated = await trips(() => assign(again, { categoryId: first.id, month, amount: cents(9000) }));
  expect(repeated.trips).toBe(1);
});

it("adding, changing and approving transactions make few trips to the database, one after another", async () => {
  const { user, planId, ctx, trips } = await planToCount();
  const otherPlanId = ulid();
  await real
    .insert(s.plans)
    .values({ id: otherPlanId, householdId: user.householdId, name: "Riley's plan", personName: "Riley" });
  await real.insert(s.sharingPairs).values({
    id: ulid(),
    householdId: user.householdId,
    planAId: planId,
    planBId: otherPlanId,
  });
  await createCategories(ctx(), { groups: [{ name: "Everyday", categories: ["Groceries", "Rent"] }] });
  const [first, second] = (await real
    .select()
    .from(s.categories)
    .where(and(eq(s.categories.planId, planId), eq(s.categories.role, "spending")))) as [s.Category, s.Category];
  const account = async (name: string) =>
    (await createAccount(ctx(), { name, kind: "chequing", startingBalance: cents(0), date: "2026-11-01" })).value.id;
  const [accountId, toAccountId] = [await account("Chequing"), await account("Bills")];
  const date = "2026-12-10";
  const input = { accountId, date, payee: "Market", lines: [{ categoryId: first.id, amount: cents(-1200) }] };
  const linesOf = (id: string) =>
    real.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, id));

  // The revision with all it needs, the lines the totals have, the months' figures, and the write.
  const added = await trips(() => createTransaction(ctx(), input));
  expect(added.trips).toBe(4);
  const shared = await trips(() => createTransaction(ctx(), { ...input, shared: true }));
  expect(shared.trips).toBe(4);
  const { id } = shared.result.value;
  const [line] = await linesOf(id);

  // Nothing here changes the totals.
  expect((await trips(() => setCleared(ctx(), id, true))).trips).toBe(2);
  // What the form names is read once it's merged with what's saved: one more than adding.
  const opened = { ...input, lines: [{ id: line!.id, categoryId: first.id, amount: cents(-1200) }] };
  const memo = await trips(() => updateTransaction(ctx(), id, { ...opened, memo: "Fruit", opened }));
  expect(memo.trips).toBe(3);
  const lines = [{ id: line!.id, categoryId: second.id, amount: cents(-1500) }];
  const edited = await trips(() => updateTransaction(ctx(), id, { ...opened, lines, opened }));
  expect(edited.trips).toBe(5);
  expect((await linesOf(id)).map((l) => [l.categoryId, l.amount])).toEqual([[second.id, -1500]]);
  expect((await trips(() => deleteTransaction(ctx(), id))).trips).toBe(4);

  const transfer = { fromAccountId: accountId, toAccountId, amount: cents(5000), date };
  const moved = await trips(() => createTransfer(ctx(), transfer));
  expect(moved.trips).toBe(4);
  const { from, to } = moved.result.value;
  expect((await trips(() => updateTransfer(ctx(), to.id, { amount: cents(6000), date }))).trips).toBe(5);
  // Either side finds the other.
  expect((await trips(() => deleteTransaction(ctx(), from.id))).trips).toBe(4);
  const sides = await real.select().from(s.transactions).where(eq(s.transactions.transferTransactionId, from.id));
  expect(sides.map((t) => [t.id, t.amount, t.deletedAt !== null])).toEqual([[to.id, 6000, true]]);

  const waiting = added.result.value.id;
  await real.update(s.transactions).set({ needsReview: true }).where(eq(s.transactions.id, waiting));
  await real.batch(
    (await rebuildStatements(real, planId, "2026-12")) as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
  );
  const approved = await trips(() => approve(ctx(), [{ transactionId: waiting, categoryId: second.id }]));
  expect(approved.trips).toBe(4);

  // The payee given to a bank's transaction is remembered: what that takes is read with what the form names.
  const fromBank = async () => {
    const { value } = await createTransaction(ctx(), input);
    await real
      .update(s.transactions)
      .set({ payeeRaw: "SQ *BLUEBIRD CAFE VANCOUVER BC", needsReview: true })
      .where(eq(s.transactions.id, value.id));
    return value.id;
  };
  const bankId = await fromBank();
  const renamed = await trips(() => updateTransaction(ctx(), bankId, { ...input, payee: "Bluebird" }));
  expect(renamed.trips).toBe(3);
  // One more for what's shared of the others waiting, which get the new payee too.
  const [nextId] = [await fromBank(), await fromBank()];
  const renamedAll = await trips(() => updateTransaction(ctx(), nextId, { ...input, payee: "Bluebird" }));
  expect(renamedAll.trips).toBe(4);
  expect(renamedAll.result.summary).toContain("and the payee of 1 other to approve");
  await real.batch(
    (await rebuildStatements(real, planId, "2026-12")) as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
  );

  const scheduled = await createScheduled(ctx(), { ...input, frequency: "monthly", date: "2026-12-20" });
  const entered = await trips(() => enterNow(ctx(), scheduled.value.id));
  expect(entered.trips).toBe(4);
  expect(entered.result.summary).toBe("Entered the scheduled −$12.00 at Market in Chequing today");

  expect(await rebuildStatements(real, planId, "2026-12")).toEqual([]);
});

it("settling a tab and undoing that make few trips to the database, one after another", async () => {
  const { user, planId, ctx, trips } = await planToCount();
  const otherPlanId = ulid();
  await real
    .insert(s.plans)
    .values({ id: otherPlanId, householdId: user.householdId, name: "Riley's plan", personName: "Riley" });
  const pair = await createPair(real, user, { planAId: planId, planBId: otherPlanId }, NOW);
  const [shared] = await createSharedCategories(real, user, ["Groceries"], NOW);
  const place = { accountId: "", categoryId: "" };
  for (const id of [planId, otherPlanId]) {
    const own = { ...ctx(), planId: id, scope: undefined };
    await createCategories(
      { ...own, idempotencyKey: ulid() },
      { groups: [{ name: "Everyday", categories: ["Food"] }] },
    );
    const account = await createAccount(
      { ...own, idempotencyKey: ulid() },
      { name: "Chequing", kind: "chequing", startingBalance: cents(100_000), date: "2026-11-01" },
    );
    const [category] = await real
      .select()
      .from(s.categories)
      .where(and(eq(s.categories.planId, id), eq(s.categories.role, "spending")));
    const [plan] = await real.select().from(s.plans).where(eq(s.plans.id, id));
    const mapping = { categoryId: category!.id, sharedCategoryId: shared!.id };
    await setMappings(real, user, plan!, { import: [mapping] }, NOW);
    await setSettlementAccount(real, user, plan!, account.value.id, NOW);
    if (id === planId) Object.assign(place, { accountId: account.value.id, categoryId: category!.id });
  }
  const lines = [{ categoryId: place.categoryId, amount: cents(-5000) }];
  await createTransaction(ctx(), {
    accountId: place.accountId,
    date: "2026-12-10",
    payee: "Shop",
    lines,
    shared: true,
  });
  await addAllToDefault(ctx());
  const [tab] = await real.select().from(s.tabs).where(eq(s.tabs.sharingPairId, pair.id));

  expect((await trips(() => settlementPreview(ctx().db, ctx().scope!.plan, tab!.id))).trips).toBe(1);
  // The revisions with all the preview says, each plan's payee and waiting e-Transfer, and the write. Between them,
  // the lines the totals have and the months' figures: one for each plan, both at once.
  const settled = await trips(() => settleTab(ctx(), tab!.id, { netA: 2500 }));
  expect(settled.trips).toBe(3 + 2 * 2);
  // Nothing was matched, so what's undone is all found with the revisions.
  const undone = await trips(() => undoSettlement(ctx(), settled.result.value.settlementId));
  expect(undone.trips).toBe(2 + 2 * 2);

  // An e-Transfer it's matched with takes no more to settle, and one more to undo: its payee, named from the bank's text.
  const etransfer = await createTransaction(ctx(), {
    accountId: place.accountId,
    date: "2026-12-14",
    lines: [{ categoryId: null, amount: cents(2500) }],
  });
  await real
    .update(s.transactions)
    .set({ source: "bank", externalId: "etr", payeeRaw: "INTERAC E-TRANSFER", needsReview: true })
    .where(eq(s.transactions.id, etransfer.value.id));
  await real.batch(
    (await rebuildStatements(real, planId, "2026-12")) as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
  );
  const matched = await trips(() => settleTab(ctx(), tab!.id, { netA: 2500 }));
  expect(matched.result.value.matched).toBe(1);
  expect(matched.trips).toBe(3 + 2 * 2);
  const split = await trips(() => undoSettlement(ctx(), matched.result.value.settlementId));
  expect(split.trips).toBe(3 + 2 * 2);
  for (const id of [planId, otherPlanId]) expect(await rebuildStatements(real, id, "2026-12")).toEqual([]);
});
