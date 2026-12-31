import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { type InferRequestType, parseResponse } from "hono/client";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { DEFAULT_TIME_ZONE, monthOf, todayIn } from "../../domain/months";
import { finishBody, uploadRequests } from "../../domain/ynab/batches";
import { type PlanUpdate, planUpdate, UPDATE_STEP_ROWS } from "../../domain/ynab/follow";
import { type FollowState, readFollowState } from "../../domain/ynab/followState";
import { mapYnabPlan, type MappedPlan } from "../../domain/ynab/map";
import { packFigures } from "../../domain/ynab/packFigures";
import type { YnabPlan } from "../../domain/ynab/schema";
import { ynabTestPlan } from "../../domain/ynab/testPlan";
import { DEV_SEED, seedDevData } from "../devSeed";
import { applyUpdate } from "../services/followYnab";
import { rebuildStatements } from "../services/totals";
import { api, db, planApi, sendUploadRequest } from "../test/api";

const currentMonth = monthOf(todayIn(DEFAULT_TIME_ZONE, Date.now()));

let planId: string;

const ynabImport = planApi.import.ynab;
type Update = InferRequestType<typeof ynabImport.update.$post>["json"];

function mapped(ynab: YnabPlan, kinds = {}): MappedPlan {
  const result = mapYnabPlan(ynab, { planId, currency: "CAD", kinds });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.plan;
}

async function importPlan(ynab: YnabPlan, serverKnowledge = 1) {
  const plan = mapped(ynab);
  const requests = uploadRequests(plan, currentMonth);
  const uploadId = ulid();
  const param = { planId };
  await parseResponse(
    ynabImport.start.$post({
      param,
      json: { uploadId, ynabPlanName: ynab.name, ynabPlanId: ynab.id, total: requests.length },
    }),
  );
  while ((await parseResponse(ynabImport.clear.$post({ param, json: { uploadId } }))).position === 0);
  for (const [i, r] of requests.entries()) await parseResponse(sendUploadRequest(planId, uploadId, i + 1, r));
  await parseResponse(
    ynabImport.finish.$post({
      param,
      query: { upload: uploadId, position: String(requests.length + 1) },
      json: finishBody(plan, serverKnowledge),
    }),
  );
  // So a change made next has a time of its own.
  await new Promise((r) => setTimeout(r, 3));
}

async function state(): Promise<FollowState> {
  const text = (part: "plan" | "transactions" | "lines") =>
    parseResponse(ynabImport.follow[":part"].$get({ param: { planId, part } }));
  const read = readFollowState(await text("plan"), await text("transactions"), await text("lines"));
  if (!read) throw new Error("The plan changed.");
  return read;
}

async function update(
  ynab: YnabPlan,
  take: string[] = [],
  serverKnowledge?: number,
): Promise<PlanUpdate & { summary: string | null }> {
  await new Promise((r) => setTimeout(r, 3));
  const now = await state();
  const plan = mapped(
    ynab,
    Object.fromEntries([...now.accounts.values()].flatMap((a) => (a.ynabId ? [[a.ynabId, a.kind]] : []))),
  );
  const found = planUpdate(plan, now, { currentMonth, take: new Set(take) });
  let revision = now.revision;
  let summary: string | null = null;
  for (const [i, step] of found.steps.entries()) {
    const finish =
      i === found.steps.length - 1
        ? {
            ynabPlanId: ynab.id,
            ynabPlanName: ynab.name,
            figures: packFigures(plan.ynab),
            ...(serverKnowledge !== undefined && { serverKnowledge }),
            counts: found.counts,
          }
        : null;
    ({ revision, summary } = await parseResponse(
      ynabImport.update.$post({ param: { planId }, json: { revision, ...step, finish } }),
    ));
  }
  await new Promise((r) => setTimeout(r, 3));
  await consistent();
  return { ...found, summary };
}

/** The stored totals are what a rebuild from the transactions gives. */
async function consistent() {
  expect(await rebuildStatements(db, planId, currentMonth)).toEqual([]);
}
const nothing = { added: 0, changed: 0, removed: 0, other: 0 };
const transactionsOf = async (name: string) =>
  (
    await db
      .select({ t: s.transactions, payee: s.payees.name })
      .from(s.transactions)
      .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
      .where(eq(s.transactions.planId, planId))
  )
    .filter((r) => r.payee === name && !r.t.deletedAt)
    .map((r) => r.t);
const change = <T extends { id: string }>(rows: T[], id: string, fields: Partial<T>) =>
  Object.assign(
    rows.find((r) => r.id === id)!,
    fields,
  );
/** Shares the plan's shopping with another plan, and answers how to read what's shared of it. */
async function shareShopping() {
  const other = ulid();
  await db
    .insert(s.plans)
    .values({ id: other, householdId: DEV_SEED.household.id, name: "Other", personName: "Riley" });
  const pair = await api.sharing.pairs.$post({ json: { planAId: planId, planBId: other } });
  expect(pair.status).toBeLessThan(300);

  const shop = ynabTestPlan().transactions.find((x) => x.id === "t-shop")!;
  const [found] = await db
    .select({ lineId: s.transactionLines.id })
    .from(s.transactionLines)
    .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
    .where(
      and(
        eq(s.transactions.planId, planId),
        eq(s.transactions.date, shop.date),
        eq(s.transactionLines.amount, shop.amount / 10),
      ),
    );
  const { lineId } = found!;
  expect((await planApi.shared.$post({ param: { planId }, json: { lineIds: [lineId] } })).status).toBeLessThan(300);
  return async () => (await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, lineId) }))!;
}
const categoryNamed = async (name: string) =>
  (await db.query.categories.findFirst({ where: and(eq(s.categories.planId, planId), eq(s.categories.name, name)) }))!;

beforeEach(async () => {
  await seedDevData(db);
  await db.delete(s.importUsage);
  planId = ulid();
  await db
    .insert(s.plans)
    .values({ id: planId, householdId: DEV_SEED.household.id, name: "Following", personName: "Sam" });
});

describe("a plan that follows YNAB", () => {
  it("finds nothing to do when nothing changed, and logs nothing", async () => {
    await importPlan(ynabTestPlan());
    const { counts, kept, summary, steps } = await update(ynabTestPlan());
    expect({ counts, kept, summary }).toEqual({ counts: nothing, kept: [], summary: null });
    expect(steps).toHaveLength(1);
    const status = (await parseResponse(ynabImport.$get({ param: { planId } }))).import!;
    expect(status).toMatchObject({ ynabPlanId: "plan", acceptedAt: null });
    expect(status.updatedAt).toBeGreaterThan(status.importedAt);
  });

  it("keeps how far YNAB's plan was at the import and each update, so an older file is known", async () => {
    await importPlan(ynabTestPlan(), 5);
    expect((await state()).serverKnowledge).toBe(5);
    await update(ynabTestPlan(), [], 8);
    expect((await state()).serverKnowledge).toBe(8);
    // An app from before Allot kept it: what it brought in could be newer than the 8.
    await update(ynabTestPlan());
    expect((await state()).serverKnowledge).toBeNull();
  });

  it("checks the whole plan's totals only when an update changes something", async () => {
    await importPlan(ynabTestPlan());
    const plan = (await db.query.plans.findFirst({ where: eq(s.plans.id, planId) }))!;
    const user = (await db.query.users.findFirst({ where: eq(s.users.id, DEV_SEED.users[0].id) }))!;
    /** Stores the update for `ynab`, and says how many of its statements add up the plan or check its transfers. */
    const checks = async (ynab: YnabPlan) => {
      const now = await state();
      const step = planUpdate(mapped(ynab), now, { currentMonth }).steps[0]!;
      const queries: string[] = [];
      const d1 = new Proxy(env.DB, {
        get(target, key) {
          if (key === "prepare") return (query: string) => (queries.push(query), target.prepare(query));
          const value = Reflect.get(target, key) as unknown;
          return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
      await applyUpdate(
        { db: drizzle(d1, { schema: s }), plan, user },
        { revision: now.revision, ...step, finish: null },
      );
      await new Promise((r) => setTimeout(r, 3));
      await consistent();
      return queries.filter((q) => q.includes("SELECT NULL, 0 WHERE") || q.includes(`insert into "account_totals"`))
        .length;
    };
    expect(await checks(ynabTestPlan())).toBe(0);
    const ynab = ynabTestPlan();
    change(ynab.transactions, "t-shop", { amount: -31_000 });
    expect(await checks(ynab)).toBe(4);
    ynab.months[0]!.categories = ynab.months[0]!.categories.map((c) =>
      c.id === "c-dining" ? { ...c, budgeted: 70_000 } : c,
    );
    expect(await checks(ynab)).toBe(4);
    change(ynab.transactions, "t-uncat", { deleted: true });
    expect(await checks(ynab)).toBe(4);
    expect(await checks(ynab)).toBe(0);
  });

  it("brings in new, changed and removed transactions, and keeps a moved one's row", async () => {
    await importPlan(ynabTestPlan());
    const [before] = await transactionsOf("Employer");
    const ynab = ynabTestPlan();
    const model = ynab.transactions[0]!;
    ynab.transactions.push({
      ...model,
      id: "t-new",
      amount: -12_340,
      payee_id: "p-new",
      category_id: "c-dining",
      date: "2026-12-10",
    });
    ynab.payees.push({ id: "p-new", name: "New café", transfer_account_id: null, deleted: false });
    // Another date gives another ID when mapped; the row it has stays.
    change(ynab.transactions, "t-pay", { date: "2026-11-20", amount: 2_100_000 });
    change(ynab.transactions, "t-uncat", { deleted: true });
    // Both sides of the transfer.
    change(ynab.transactions, "t-pay-card-out", { amount: -60_000 });
    change(ynab.transactions, "t-pay-card-in", { amount: 60_000 });
    const { counts, changes, kept, summary } = await update(ynab);
    expect(kept).toEqual([]);
    expect(counts).toEqual({ added: 1, changed: 3, removed: 1, other: 1 });
    expect(changes).toMatchObject([{ kind: "payee", what: "added", name: "New café" }]);
    expect(summary).toBe("Updated from YNAB: 1 transaction added, 3 changed and 1 removed");
    const [after] = await transactionsOf("Employer");
    expect(after).toMatchObject({ id: before!.id, date: "2026-11-20", amount: 210_000 });
    expect(await transactionsOf("New café")).toMatchObject([{ amount: -1_234, source: "ynab" }]);
    expect((await update(ynab)).counts).toEqual(nothing);

    // Back in YNAB, back in Allot.
    change(ynab.transactions, "t-uncat", { deleted: false });
    expect((await update(ynab)).counts).toEqual({ ...nothing, added: 1 });
    expect((await update(ynab)).counts).toEqual(nothing);
  });

  it("follows splits, categories, payee names, schedules, assigned amounts and notes", async () => {
    await importPlan(ynabTestPlan());
    const ynab = ynabTestPlan();
    ynab.subtransactions = ynab.subtransactions.filter((x) => x.id !== "s-2");
    change(ynab.subtransactions, "s-1", { amount: -40_000 });
    change(ynab.categories, "c-dining", { name: "Restaurants" });
    change(ynab.category_groups, "g-food", { name: "Eating" });
    // Two payees swap names.
    change(ynab.payees, "p-market", { name: "Employer" });
    change(ynab.payees, "p-market-2", { name: "Employer" });
    change(ynab.payees, "p-work", { name: "Corner market" });
    change(ynab.scheduled_transactions, "sched", { amount: -25_000, date_next: "2027-02-01" });
    ynab.months[0]!.note = "Changed";
    ynab.months[0]!.categories = ynab.months[0]!.categories.map((c) =>
      c.id === "c-groceries" ? { ...c, budgeted: 0 } : c.id === "c-dining" ? { ...c, budgeted: 70_000 } : c,
    );
    const { kept, changes } = await update(ynab);
    expect(kept).toEqual([]);
    expect(changes.map((c) => [c.kind, c.what, c.name, c.oldName, c.from, c.to, c.fields])).toEqual([
      ["group", "changed", "Eating", "Food", null, null, []],
      ["category", "changed", "Restaurants", "Dining out", null, null, []],
      ["payee", "changed", "Employer", "Corner market", null, null, []],
      ["payee", "changed", "Corner market", "Employer", null, null, []],
      ["scheduled", "changed", "Employer", null, null, null, ["date", "amount"]],
      ["assigned", "changed", "Restaurants", null, 0, 7_000, []],
      ["assigned", "changed", "Groceries", null, 50_000, 0, []],
      ["note", "changed", "", null, null, null, []],
    ]);
    expect(await categoryNamed("Restaurants")).toBeDefined();
    expect((await transactionsOf("Corner market")).map((t) => t.amount)).toEqual([200_000]);
    expect(
      await db.select({ amount: s.assignments.amount }).from(s.assignments).where(eq(s.assignments.planId, planId)),
    ).toEqual([{ amount: 7_000 }]);
    expect(
      await db
        .select({ amount: s.scheduledTransactions.amount, nextDate: s.scheduledTransactions.nextDate })
        .from(s.scheduledTransactions)
        .where(eq(s.scheduledTransactions.planId, planId)),
    ).toEqual([{ amount: -2_500, nextDate: "2027-02-01" }]);
    expect((await update(ynab)).counts).toEqual(nothing);
  });

  it("removes the months ahead once YNAB has nothing assigned in them", async () => {
    const far = "2040-01";
    const ynab = ynabTestPlan();
    const [month] = ynab.months;
    const later = (budgeted: number) => ({
      ...month!,
      month: `${far}-01`,
      categories: month!.categories.map((c) => ({ ...c, budgeted: c.id === "c-groceries" ? budgeted : 0 })),
    });
    await importPlan({ ...ynab, months: [...ynab.months, later(20_000)] });
    const last = async () =>
      (await db.select().from(s.planMonths).where(eq(s.planMonths.planId, planId)).orderBy(s.planMonths.month)).at(-1)!
        .month;
    expect(await last()).toBe(far);
    await update({ ...ynab, months: [...ynab.months, later(0)] });
    expect(await last()).toBe(currentMonth);
  });

  it("deletes a category YNAB deleted, once its transactions have moved", async () => {
    await importPlan(ynabTestPlan());
    const ynab = ynabTestPlan();
    change(ynab.categories, "c-groceries", { deleted: true });
    for (const x of ynab.subtransactions) if (x.category_id === "c-groceries") x.category_id = "c-dining";
    for (const x of [...ynab.transactions, ...ynab.scheduled_transactions])
      if (x.category_id === "c-groceries") x.category_id = "c-dining";
    ynab.months[0]!.categories = ynab.months[0]!.categories.filter((c) => c.id !== "c-groceries");
    await update(ynab);
    expect((await categoryNamed("Groceries")).deletedAt).not.toBeNull();
    expect((await update(ynab)).counts).toEqual(nothing);
  });

  it("keeps what was changed in Allot, lists it, and takes YNAB's version when asked", async () => {
    await importPlan(ynabTestPlan());
    const [pay] = await transactionsOf("Employer");
    const groceries = await categoryNamed("Groceries");
    const dining = await categoryNamed("Dining out");
    // Changed, deleted and added in Allot; money taken away and money assigned.
    expect(
      (
        await planApi.months[":month"].assigned[":categoryId"].$put({
          param: { planId, month: "2026-11", categoryId: groceries.id },
          json: { amount: 0 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await planApi.months[":month"].assigned[":categoryId"].$put({
          param: { planId, month: "2026-11", categoryId: dining.id },
          json: { amount: 5_000 },
        })
      ).status,
    ).toBe(200);
    const [shop] = (await transactionsOf("Corner market")).filter((t) => t.amount === -3_000);
    expect(
      (await planApi.transactions[":transactionId"].$delete({ param: { planId, transactionId: shop!.id } })).status,
    ).toBe(200);
    const line = (await db.query.transactionLines.findFirst({ where: eq(s.transactionLines.transactionId, pay!.id) }))!;
    const added = await planApi.transactions.$post({
      param: { planId },
      json: {
        accountId: pay!.accountId,
        date: "2026-12-05",
        payee: "Only here",
        lines: [{ categoryId: dining.id, amount: -500 }],
      },
    });
    expect(added.status).toBe(201);
    const edit = await planApi.transactions[":transactionId"].$put({
      param: { planId, transactionId: pay!.id },
      json: {
        accountId: pay!.accountId,
        date: pay!.date,
        payee: "Employer",
        memo: "My note",
        lines: [{ id: line.id, categoryId: line.categoryId, amount: line.amount }],
      },
    });
    expect(edit.status).toBe(200);

    // YNAB changes the same transaction meanwhile.
    const ynab = ynabTestPlan();
    change(ynab.transactions, "t-pay", { amount: 2_200_000 });
    const { kept, counts } = await update(ynab);
    expect(counts).toEqual(nothing);
    expect(kept.map((k) => [k.kind, k.reason, k.name, k.ours, k.theirs]).sort()).toEqual(
      [
        ["assigned", "changed", "Dining out", 5_000, 0],
        ["assigned", "changed", "Groceries", 0, 50_000],
        ["transaction", "added", "Only here", -500, null],
        ["transaction", "changed", "Employer", 200_000, 220_000],
        ["transaction", "deleted", "Corner market", null, -3_000],
      ].sort(),
    );
    expect(kept.find((k) => k.name === "Employer")!.fields.sort()).toEqual(["amount", "memo"]);
    // Still so the next time.
    expect((await update(ynab)).kept).toHaveLength(5);

    const all = await update(
      ynab,
      kept.map((k) => k.key),
    );
    expect(all.kept).toEqual([]);
    expect(all.counts).toEqual({ added: 1, changed: 1, removed: 1, other: 2 });
    expect(await transactionsOf("Employer")).toMatchObject([{ id: pay!.id, amount: 220_000, memo: null }]);
    const clean = await update(ynab);
    expect({ counts: clean.counts, kept: clean.kept }).toEqual({ counts: nothing, kept: [] });
  });

  it("goes back to following a row once Allot and YNAB agree, and keeps a target set in Allot", async () => {
    await importPlan(ynabTestPlan());
    const dining = await categoryNamed("Dining out");
    expect(
      (
        await planApi.categories[":categoryId"].$patch({
          param: { planId, categoryId: dining.id },
          json: { monthlyTarget: 9_000 },
        })
      ).status,
    ).toBe(200);
    expect((await update(ynabTestPlan())).kept).toEqual([]);
    const ynab = ynabTestPlan();
    change(ynab.categories, "c-dining", { name: "Restaurants" });
    expect((await update(ynab)).kept).toEqual([]);
    expect(await categoryNamed("Restaurants")).toMatchObject({ id: dining.id, monthlyTarget: 9_000 });
  });

  it("leaves a category deleted in Allot deleted: what YNAB has in it needs a category", async () => {
    await importPlan(ynabTestPlan());
    const groceries = await categoryNamed("Groceries");
    const dining = await categoryNamed("Dining out");
    expect(
      (
        await planApi.categories[":categoryId"].$delete({
          param: { planId, categoryId: groceries.id },
          query: { moveTo: dining.id },
        })
      ).status,
    ).toBe(200);
    const ynab = ynabTestPlan();
    ynab.transactions.push({ ...ynab.transactions[1]!, id: "t-later", date: "2026-12-11", amount: -7_000 });
    const { kept, counts } = await update(ynab);
    expect(counts).toEqual({ ...nothing, added: 1 });
    expect(kept).toContainEqual(expect.objectContaining({ kind: "category", reason: "deleted", name: "Groceries" }));
    const later = (await transactionsOf("Corner market")).find((t) => t.amount === -700)!;
    expect(
      await db.query.transactionLines.findFirst({ where: eq(s.transactionLines.transactionId, later.id) }),
    ).toMatchObject({ categoryId: null });
  });

  it("splits a large update into requests that each leave the plan whole", async () => {
    await importPlan(ynabTestPlan());
    const ynab = ynabTestPlan();
    for (let i = 0; i < UPDATE_STEP_ROWS + 20; i++)
      ynab.transactions.push({
        ...ynab.transactions[1]!,
        id: `t-many-${i}`,
        date: "2026-12-12",
        amount: -1_000 - i * 10,
      });
    const { steps, counts } = await update(ynab);
    expect(steps).toHaveLength(2);
    expect(counts.added).toBe(UPDATE_STEP_ROWS + 20);
    expect((await update(ynab)).counts).toEqual(nothing);
  });

  it("refuses an update worked out before the plan changed, one that doesn't add up, and another YNAB plan", async () => {
    await importPlan(ynabTestPlan());
    const ynab = ynabTestPlan();
    change(ynab.transactions, "t-shop", { amount: -31_000 });
    const now = await state();
    const plan = mapped(ynab);
    const { steps, counts } = planUpdate(plan, now, { currentMonth });
    const finish = { ynabPlanId: "plan", ynabPlanName: "Made-up plan", figures: packFigures(plan.ynab), counts };
    const send = (more: Partial<Update>) =>
      ynabImport.update.$post({ param: { planId }, json: { revision: now.revision, ...steps[0]!, finish, ...more } });
    const refusals: [Partial<Update>, number, string][] = [
      [{ revision: now.revision - 1 }, 409, "import_changed"],
      [{ totals: { planMonths: [], categoryMonths: [], removedCategoryMonths: [] } }, 422, "import_totals"],
      [{ finish: { ...finish, ynabPlanId: "other" } }, 409, "other_ynab_plan"],
    ];
    for (const [more, status, code] of refusals) {
      const refused = await send(more);
      expect(refused.status).toBe(status);
      expect(await refused.json()).toMatchObject({ error: { code } });
    }
    expect((await state()).revision).toBe(now.revision);
    await consistent();
    expect((await send({})).status).toBe(200);
  });

  it("refuses rows of another plan", async () => {
    await importPlan(ynabTestPlan());
    const theirs = (await transactionsOf("Employer"))[0]!;
    planId = ulid();
    await db
      .insert(s.plans)
      .values({ id: planId, householdId: DEV_SEED.household.id, name: "Second", personName: "Sam" });
    await importPlan(ynabTestPlan());
    const ynab = ynabTestPlan();
    change(ynab.transactions, "t-pay", { amount: 2_200_000 });
    const now = await state();
    const step = planUpdate(mapped(ynab), now, { currentMonth }).steps[0]!;
    const account = { ...step, transactions: step.transactions.map((t) => ({ ...t, accountId: theirs.accountId })) };
    const refused = await ynabImport.update.$post({
      param: { planId },
      json: { revision: now.revision, ...account, finish: null },
    });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: { code: "import_missing_row" } });
    const row = { ...step, transactions: step.transactions.map((t) => ({ ...t, id: theirs.id })) };
    expect(
      (await ynabImport.update.$post({ param: { planId }, json: { revision: now.revision, ...row, finish: null } }))
        .status,
    ).toBe(422);
    expect(await db.query.transactions.findFirst({ where: eq(s.transactions.id, theirs.id) })).toMatchObject({
      amount: 200_000,
    });
  });

  it("moves a shared amount with its transaction, until it's on a tab", async () => {
    await importPlan(ynabTestPlan());
    const item = await shareShopping();
    const before = ynabTestPlan().transactions.find((x) => x.id === "t-shop")!;
    expect(await item()).toMatchObject({ originalAmount: -before.amount / 10, tabId: null });

    // Sharing alone isn't a change to the transaction, so it still follows YNAB.
    const ynab = ynabTestPlan();
    change(ynab.transactions, "t-shop", { amount: -31_000 });
    expect(await update(ynab)).toMatchObject({ kept: [], counts: { ...nothing, changed: 1 } });
    expect(await item()).toMatchObject({ originalAmount: 3_100, sharedAmount: 3_100 });

    const tab = (await db.query.tabs.findFirst({ where: eq(s.tabs.sharingPairId, (await item()).sharingPairId) }))!;
    await db
      .update(s.sharedItems)
      .set({ tabId: tab.id })
      .where(eq(s.sharedItems.lineId, (await item()).lineId));
    change(ynab.transactions, "t-shop", { amount: -42_000 });
    const { kept, counts } = await update(ynab);
    expect(counts).toEqual(nothing);
    expect(kept).toMatchObject([{ reason: "on_tab", canTake: false, ours: -3_100, theirs: -4_200 }]);
    expect(await item()).toMatchObject({ originalAmount: 3_100, tabId: tab.id });
  });

  it("stops sharing a transaction that YNAB moves to a tracking account, and not one moved to a budget account", async () => {
    await importPlan(ynabTestPlan());
    const item = await shareShopping();
    const ynab = ynabTestPlan();
    const from = ynab.transactions.find((x) => x.id === "t-shop")!.account_id;
    change(ynab.transactions, "t-shop", { account_id: from === "a-chq" ? "a-visa" : "a-chq" });
    expect(await update(ynab)).toMatchObject({ kept: [], counts: { ...nothing, changed: 1 } });
    expect(await item()).toBeDefined();

    change(ynab.transactions, "t-shop", { account_id: "a-inv", category_id: null });
    expect(await update(ynab)).toMatchObject({ kept: [], counts: { ...nothing, changed: 1 } });
    expect(await item()).toBeUndefined();
  });

  it("refuses bank links while it follows, says so in the plan list, and allows them once it has stopped", async () => {
    await importPlan(ynabTestPlan());
    const updatedAt = async () =>
      (await parseResponse(api.me.$get())).plans.find((p) => p.id === planId)!.ynabUpdatedAt;
    expect(await updatedAt()).toEqual(expect.any(Number));
    const refused = await planApi.connections["link-session"].$post({ param: { planId }, json: { provider: "fake" } });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "following_ynab" } });
    const { revision } = await state();
    expect((await ynabImport.stop.$post({ param: { planId }, json: { revision, differences: 0 } })).status).toBe(200);
    expect(await updatedAt()).toBeNull();
    expect(
      (await planApi.connections["link-session"].$post({ param: { planId }, json: { provider: "fake" } })).status,
    ).toBe(200);
    const stopped = await ynabImport.follow[":part"].$get({ param: { planId, part: "plan" } });
    expect(stopped.status).toBe(409);
    expect(await stopped.json()).toMatchObject({ error: { code: "not_following" } });
  });
});
