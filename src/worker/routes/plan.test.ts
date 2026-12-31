import { eq } from "drizzle-orm";
import { parseResponse } from "hono/client";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { AMOUNT_MAX } from "../../domain/limits";
import { cents } from "../../domain/money";
import { addMonths, DEFAULT_TIME_ZONE, todayIn, monthOf } from "../../domain/months";
import { DEV_SEED, seedDevData } from "../devSeed";
import { categoryList } from "../queries/lists";
import { monthView } from "../queries/month";
import { db, planApi } from "../test/api";
import { tripsCounted } from "../test/tripsCounted";

const THIS_MONTH = monthOf(todayIn(DEFAULT_TIME_ZONE, Date.now()));

let planId: string;

/** A fresh plan in Sam's household for each test (made-up data). */
beforeEach(async () => {
  await seedDevData(db);
  planId = ulid();
  await db
    .insert(s.plans)
    .values({ id: planId, householdId: DEV_SEED.household.id, name: "Test plan", personName: "Sam" });
});

const monthOfPlan = (month: string = THIS_MONTH) =>
  parseResponse(planApi.months[":month"].$get({ param: { planId, month } }));

const assign = (categoryId: string, amount: number, month: string = THIS_MONTH) =>
  planApi.months[":month"].assigned[":categoryId"].$put({ param: { planId, month, categoryId }, json: { amount } });

async function basics() {
  const chequing = (
    await parseResponse(
      planApi.accounts.$post({
        param: { planId },
        json: { name: "Chequing", kind: "chequing", startingBalance: 200000, date: `${THIS_MONTH}-01` },
      }),
    )
  ).value.id;
  const group = (await parseResponse(planApi.groups.$post({ param: { planId }, json: { name: "Everyday" } }))).value.id;
  const groceries = (
    await parseResponse(planApi.categories.$post({ param: { planId }, json: { groupId: group, name: "Groceries" } }))
  ).value.id;
  const dining = (
    await parseResponse(planApi.categories.$post({ param: { planId }, json: { groupId: group, name: "Dining out" } }))
  ).value.id;
  return { chequing, group, groceries, dining };
}

describe("the plan API", () => {
  it("assigns money and shows it in the month", async () => {
    const { groceries } = await basics();
    const res = await assign(groceries, 60000);
    expect(res.status).toBe(200);
    expect((await parseResponse(res)).activityId).toEqual(expect.any(String));

    const month = await monthOfPlan();
    expect(month.waiting).toBe(140000);
    const row = month.groups.flatMap((g) => g.categories).find((c) => c.id === groceries);
    expect(row).toMatchObject({ name: "Groceries", assigned: 60000, available: 60000, funded: 1 });
  });

  it("counts transactions that need a category, and keeps them out of Waiting for a job until month end", async () => {
    const { chequing } = await basics();
    const date = `${THIS_MONTH}-01`;
    await parseResponse(
      planApi.transactions.$post({
        param: { planId },
        json: { accountId: chequing, date, lines: [{ categoryId: null, amount: -1899 }] },
      }),
    );
    await parseResponse(
      planApi.transactions.$post({
        param: { planId },
        json: { accountId: chequing, date, lines: [{ categoryId: null, amount: -4521 }] },
      }),
    );
    const month = await monthOfPlan();
    expect(month.needCategory).toEqual({ count: 2, total: -6420 });
    expect(month).toMatchObject({ uncategorised: -6420, uncategorisedAvailable: -6420, waiting: 200000 });
    const later = await monthOfPlan("2099-01");
    // Today's figure in every month: this month's uncategorized spending hasn't come out of it yet.
    expect(later).toMatchObject({ uncategorisedAvailable: 0, waiting: 200000 });
  });

  it("leaves money in out of what's spent until it has a category, but not out of what's available", async () => {
    const { chequing } = await basics();
    const date = `${THIS_MONTH}-01`;
    const add = (amount: number) =>
      planApi.transactions.$post({
        param: { planId },
        json: { accountId: chequing, date, lines: [{ categoryId: null, amount }] },
      });
    await parseResponse(add(150000));
    expect(await monthOfPlan()).toMatchObject({ uncategorised: 0, uncategorisedAvailable: 150000, waiting: 200000 });
    await parseResponse(add(-6420));
    expect(await monthOfPlan()).toMatchObject({
      uncategorised: -6420,
      uncategorisedAvailable: 143580,
      needCategory: { count: 2 },
    });
    // The month after has what's left, and no spending of its own.
    expect(await monthOfPlan("2099-01")).toMatchObject({ uncategorised: 0, uncategorisedAvailable: 143580 });
  });

  it("rebuilds the stored totals, changing nothing when they're already right", async () => {
    const { groceries } = await basics();
    await parseResponse(assign(groceries, 60000));
    await db.delete(s.categoryMonths).where(eq(s.categoryMonths.planId, planId));
    expect((await parseResponse(planApi.totals.rebuild.$post({ param: { planId } }))).rowsChanged).toBeGreaterThan(0);
    expect((await parseResponse(planApi.totals.rebuild.$post({ param: { planId } }))).rowsChanged).toBe(0);
    expect((await monthOfPlan()).waiting).toBe(140000);
  });

  it("carries a category's money into a later month nothing has been stored for", async () => {
    const { groceries } = await basics();
    await parseResponse(assign(groceries, 60000));
    const later = await monthOfPlan("2099-01");
    const row = later.groups.flatMap((g) => g.categories).find((c) => c.id === groceries);
    expect(row).toMatchObject({ assigned: 0, available: 60000 });
    expect(later.waiting).toBe(140000);
  });

  it("lists accounts with balances, and a register page with lines", async () => {
    const { chequing, groceries } = await basics();
    const lines = [
      { categoryId: groceries, amount: -8000 },
      { categoryId: null, amount: -1500 },
    ];
    await parseResponse(
      planApi.transactions.$post({
        param: { planId },
        json: { accountId: chequing, date: `${THIS_MONTH}-02`, payee: "Costco", lines },
      }),
    );
    const accounts = (await parseResponse(planApi.accounts.$get({ param: { planId } }))).accounts;
    expect(accounts).toEqual([
      expect.objectContaining({ name: "Chequing", balance: 190500, clearedBalance: 200000, toApprove: 0 }),
    ]);

    const page = await parseResponse(
      planApi.transactions.$get({ param: { planId }, query: { accountId: chequing, limit: "1" } }),
    );
    expect(page.transactions).toHaveLength(1);
    expect(page.transactions[0]).toMatchObject({ payee: "Costco", amount: -9500 });
    expect(page.transactions[0]!.lines).toHaveLength(2);
    const next = await parseResponse(
      planApi.transactions.$get({ param: { planId }, query: { accountId: chequing, cursor: page.nextCursor! } }),
    );
    expect(next.transactions.map((t) => t.payee)).toEqual(["Starting balance"]);
    expect(next.nextCursor).toBeNull();
  });

  it("shows a transfer's other account and category on both sides", async () => {
    const { chequing, groceries } = await basics();
    const tfsa = (
      await parseResponse(
        planApi.accounts.$post({
          param: { planId },
          json: { name: "TFSA", kind: "investment", onBudget: false, startingBalance: 0 },
        }),
      )
    ).value.id;
    await parseResponse(
      planApi.transfers.$post({
        param: { planId },
        json: {
          fromAccountId: chequing,
          toAccountId: tfsa,
          amount: 50000,
          date: `${THIS_MONTH}-03`,
          categoryId: groceries,
        },
      }),
    );

    const [out] = (
      await parseResponse(planApi.transactions.$get({ param: { planId }, query: { accountId: chequing, limit: "1" } }))
    ).transactions;
    expect(out).toMatchObject({
      amount: -50000,
      transferAccountId: tfsa,
      lines: [expect.objectContaining({ categoryId: groceries })],
    });
    const into = (
      await parseResponse(planApi.transactions.$get({ param: { planId }, query: { accountId: tfsa } }))
    ).transactions.find((t) => t.amount === 50000);
    expect(into).toMatchObject({
      transferAccountId: chequing,
      transferLines: [{ id: expect.any(String), categoryId: groceries, amount: -50000, memo: null }],
      lines: [expect.objectContaining({ categoryId: null })],
    });
  });

  it("undoes a change from the activity list", async () => {
    const { groceries } = await basics();
    await parseResponse(assign(groceries, 60000));
    const [latest] = (await parseResponse(planApi.activity.$get({ param: { planId }, query: {} }))).entries;
    expect(latest).toMatchObject({
      summary: expect.stringContaining("Assigned $600.00 to Groceries"),
      actor: "Sam",
      canUndo: true,
    });
    expect(
      (await planApi.activity[":activityId"].undo.$post({ param: { planId, activityId: latest!.id } })).status,
    ).toBe(200);
    expect((await monthOfPlan()).waiting).toBe(200000);
    const [undo, original] = (await parseResponse(planApi.activity.$get({ param: { planId }, query: {} }))).entries;
    expect(undo!.canUndo).toBe(false);
    expect(original).toMatchObject({ canUndo: false, undone: true, undoneBy: undo!.id, undoneAt: undo!.at });
  });

  it("says who made a change, and what an everyday one was about", async () => {
    const { chequing, groceries } = await basics();
    await parseResponse(assign(groceries, 100));
    await parseResponse(assign(groceries, 0));
    const made = await parseResponse(
      planApi.transactions.$post({
        param: { planId },
        json: { accountId: chequing, date: `${THIS_MONTH}-03`, lines: [{ categoryId: groceries, amount: -1234 }] },
      }),
    );
    await parseResponse(
      planApi.transactions[":transactionId"].cleared.$put({
        param: { planId, transactionId: made.value.id },
        json: { cleared: true },
      }),
    );
    const entries = (await parseResponse(planApi.activity.$get({ param: { planId }, query: { limit: "4" } }))).entries;
    expect(entries.map((e) => [e.action, e.subject, e.mine])).toEqual([
      ["transaction.cleared", `cleared:${made.value.id}`, true],
      ["transaction.create", null, true],
      ["assign", `assign:${THIS_MONTH}:${groceries}`, true],
      ["assign", `assign:${THIS_MONTH}:${groceries}`, true],
    ]);
  });
});

describe("safe retries", () => {
  it("replays a write sent twice with the same Idempotency-Key", async () => {
    const { chequing, groceries } = await basics();
    const body = { accountId: chequing, date: `${THIS_MONTH}-03`, lines: [{ categoryId: groceries, amount: -1234 }] };
    const headers = { "Idempotency-Key": "retry-test-0001" };
    const first = await parseResponse(planApi.transactions.$post({ param: { planId }, json: body }, { headers }));
    const second = await parseResponse(planApi.transactions.$post({ param: { planId }, json: body }, { headers }));
    expect(second).toEqual(first);
    const page = await parseResponse(planApi.transactions.$get({ param: { planId }, query: { accountId: chequing } }));
    expect(page.transactions).toHaveLength(2);
  });

  it("replays an undo instead of saying it's already undone", async () => {
    const { groceries } = await basics();
    const { activityId } = await parseResponse(assign(groceries, 100));
    const headers = { "Idempotency-Key": "undo-retry-0001" };
    const first = await parseResponse(
      planApi.activity[":activityId"].undo.$post({ param: { planId, activityId } }, { headers }),
    );
    const second = await planApi.activity[":activityId"].undo.$post({ param: { planId, activityId } }, { headers });
    expect(second.status).toBe(200);
    expect(await parseResponse(second)).toEqual(first);
  });

  it("redoes an undone change, and only in its own plan", async () => {
    const { groceries } = await basics();
    const { activityId } = await parseResponse(assign(groceries, 100));
    await parseResponse(planApi.activity[":activityId"].undo.$post({ param: { planId, activityId } }));
    const headers = { "Idempotency-Key": "redo-retry-0001" };
    const redo = () => planApi.activity[":activityId"].redo.$post({ param: { planId, activityId } }, { headers });
    const first = await parseResponse(redo());
    expect(first).toMatchObject({ action: "redo", undoable: false });
    expect(await parseResponse(redo())).toEqual(first);
    const missing = await planApi.activity[":activityId"].redo.$post({ param: { planId, activityId: "elsewhere" } });
    expect(missing.status).toBe(404);
  });

  it("refuses a malformed Idempotency-Key", async () => {
    await basics();
    const res = await planApi.groups.$post(
      { param: { planId }, json: { name: "Bills" } },
      { headers: { "Idempotency-Key": "no spaces allowed" } },
    );
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { code: "idempotency_key_invalid" } });
  });
});

describe("errors", () => {
  it("answers bad input with 422 and the field that's wrong", async () => {
    const res = await planApi.accounts.$post({
      param: { planId },
      json: { name: "Visa", kind: "credit_card", startingBalance: 12.5 },
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      error: { code: "invalid_input", message: expect.stringContaining("startingBalance") },
    });
  });

  it("refuses an amount past the limit, and one that was past it can be brought down", async () => {
    const { chequing } = await basics();
    const body = (amount: number, lineId?: string) => ({
      accountId: chequing,
      date: `${THIS_MONTH}-01`,
      lines: [{ id: lineId, categoryId: null, amount }],
    });
    const res = await planApi.transactions.$post({ param: { planId }, json: body(-AMOUNT_MAX - 1) });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      error: { code: "invalid_input", message: "lines.0.amount: is too large" },
    });

    const { value } = await parseResponse(planApi.transactions.$post({ param: { planId }, json: body(-AMOUNT_MAX) }));
    // As one saved before there was a limit.
    const before = -5 * AMOUNT_MAX;
    await db
      .update(s.transactionLines)
      .set({ amount: cents(before) })
      .where(eq(s.transactionLines.transactionId, value.id));
    await db
      .update(s.transactions)
      .set({ amount: cents(before) })
      .where(eq(s.transactions.id, value.id));
    const [line] = await db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, value.id));
    const changed = await planApi.transactions[":transactionId"].$put({
      param: { planId, transactionId: value.id },
      json: { ...body(-500, line!.id), opened: body(before, line!.id) },
    });
    expect(changed.status).toBe(200);
  });

  it("passes a service's own error through with its status", async () => {
    const { chequing } = await basics();
    const res = await planApi.transfers.$post({
      param: { planId },
      json: { fromAccountId: chequing, toAccountId: chequing, amount: 100, date: `${THIS_MONTH}-01` },
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      error: { code: "same_account", message: "Choose two different accounts." },
    });
  });

  it("hides another household's plan", async () => {
    planId = "01JOTHERPLANNOTMINE0000000";
    await db
      .insert(s.households)
      .values({ id: "01JOTHERHOUSEHOLD000000000", name: "Other household" })
      .onConflictDoNothing();
    await db
      .insert(s.plans)
      .values({ id: planId, householdId: "01JOTHERHOUSEHOLD000000000", name: "Other plan", personName: "Other" })
      .onConflictDoNothing();
    const param = { planId };
    for (const res of [
      await planApi.months[":month"].$get({ param: { planId, month: THIS_MONTH } }),
      await planApi.accounts.$get({ param }),
      await planApi.groups.$post({ param, json: { name: "Sneaky" } }),
    ]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ error: { code: "plan_not_found" } });
    }
  });

  it("won't undo a change from another plan through this plan's address", async () => {
    const { groceries } = await basics();
    const { activityId } = await parseResponse(assign(groceries, 100));
    planId = DEV_SEED.plans[1].id;
    const res = await planApi.activity[":activityId"].undo.$post({ param: { planId, activityId } });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "activity_not_found" } });
  });
});

describe("what's waiting for a job", () => {
  it("counts what's assigned in any month: before the plan's first, far ahead, moved, and taken back", async () => {
    const { groceries, dining } = await basics();
    const expectWaiting = async (amount: number) => {
      const rows = await db.select().from(s.assignments).where(eq(s.assignments.planId, planId));
      expect(200000 - rows.reduce((total, r) => total + r.amount, 0)).toBe(amount);
      for (const month of [-15, 0, 1, 20])
        expect((await monthOfPlan(addMonths(THIS_MONTH, month))).waiting).toBe(amount);
    };
    const assignIn = (month: number, categoryId: string, amount: number) =>
      parseResponse(assign(categoryId, amount, addMonths(THIS_MONTH, month)));
    await expectWaiting(200000);
    await assignIn(0, groceries, 10000);
    await assignIn(-14, dining, 2000);
    await assignIn(12, groceries, 30000);
    await expectWaiting(158000);

    await parseResponse(
      planApi.months[":month"].moves.$post({
        param: { planId, month: THIS_MONTH },
        json: { fromCategoryId: groceries, toCategoryId: dining, amount: 4000 },
      }),
    );
    await expectWaiting(158000);
    const last = await assignIn(12, groceries, 0);
    await expectWaiting(188000);
    await parseResponse(planApi.activity[":activityId"].undo.$post({ param: { planId, activityId: last.activityId } }));
    await expectWaiting(158000);
  });
});

describe("an empty plan", () => {
  it("is empty with categories and an account at $0.00, until money comes in", async () => {
    expect(await monthOfPlan()).toMatchObject({ empty: true, waiting: 0 });

    const group = (await parseResponse(planApi.groups.$post({ param: { planId }, json: { name: "Everyday" } }))).value;
    const category = { groupId: group.id, name: "Groceries" };
    const groceries = (await parseResponse(planApi.categories.$post({ param: { planId }, json: category }))).value.id;
    const addAccount = (name: string, startingBalance: number) =>
      parseResponse(
        planApi.accounts.$post({
          param: { planId },
          json: { name, kind: "chequing", startingBalance, date: `${THIS_MONTH}-01` },
        }),
      );
    await addAccount("Old chequing", 0);
    expect(await monthOfPlan()).toMatchObject({ empty: true, waiting: 0 });

    await addAccount("Chequing", 5000);
    await parseResponse(assign(groceries, 5000));
    // Every dollar has a job, in a month with nothing of its own too.
    for (const month of [-1, 0, 1])
      expect(await monthOfPlan(addMonths(THIS_MONTH, month))).toMatchObject({ empty: false, waiting: 0 });
  });
});

describe("the average spent", () => {
  /**
   * Groceries in a month `ahead` of this one, in a plan with these amounts spent on them: one for each month before
   * this one, then `now` in this one.
   */
  const groceriesAfter = async (spent: number[], { now = 0, ahead = 0 } = {}) => {
    const account = (
      await parseResponse(
        planApi.accounts.$post({
          param: { planId },
          json: {
            name: "Chequing",
            kind: "chequing",
            startingBalance: 500000,
            date: `${addMonths(THIS_MONTH, -spent.length)}-01`,
          },
        }),
      )
    ).value.id;
    const groupId = (await parseResponse(planApi.groups.$post({ param: { planId }, json: { name: "Everyday" } }))).value
      .id;
    const categoryId = (
      await parseResponse(planApi.categories.$post({ param: { planId }, json: { groupId, name: "Groceries" } }))
    ).value.id;
    for (const [i, amount] of [...spent, now].entries())
      if (amount > 0)
        await parseResponse(
          planApi.transactions.$post({
            param: { planId },
            json: {
              accountId: account,
              date: `${addMonths(THIS_MONTH, i - spent.length)}-01`,
              payee: "Corner Market",
              lines: [{ categoryId, amount: -amount }],
            },
          }),
        );
    const month = await monthOfPlan(addMonths(THIS_MONTH, ahead));
    return month.groups.flatMap((g) => g.categories).find((c) => c.id === categoryId)!;
  };
  const averageAfter = async (...plan: Parameters<typeof groceriesAfter>) =>
    (await groceriesAfter(...plan)).averageSpent;

  it("counts only the months the plan has", async () => {
    expect(await averageAfter([42000, 48000])).toEqual({ months: 2, amount: 45000 });
  });

  it("counts a month the plan has with nothing spent", async () => {
    expect(await averageAfter([0, 48000])).toEqual({ months: 2, amount: 24000 });
  });

  it("covers the last three months of a longer plan", async () => {
    expect(await averageAfter([90000, 30000, 0, 60000])).toEqual({ months: 3, amount: 30000 });
  });

  it("isn't given for one month, which is what was spent last month", async () => {
    expect(await averageAfter([48000])).toBeNull();
  });

  it.each([1, 2, 4])("covers the latest three months, up to this one, %i ahead", async (ahead) => {
    expect(await averageAfter([90000, 30000, 0], { now: 60000, ahead })).toEqual({ months: 3, amount: 30000 });
  });

  it("comes without last month's spending when that month hasn't happened yet", async () => {
    expect(await groceriesAfter([48000], { now: 60000, ahead: 1 })).toMatchObject({ lastSpent: 60000 });
    expect((await monthOfPlan(addMonths(THIS_MONTH, 2))).groups[0]!.categories[0]).toMatchObject({
      lastSpent: null,
      averageSpent: { months: 2, amount: 54000 },
    });
  });
});

describe("the plan screen's trips to the database", () => {
  it("reads a month in one batch", async () => {
    const { counted, trips } = tripsCounted();
    await monthView(counted, planId, "2026-12", "2026-12");
    await monthView(counted, planId, "2027-03", "2026-12");
    expect(trips).toEqual({ batches: 2, alone: 0 });
  });

  it("reads the categories in one batch, groups and categories each in their order", async () => {
    const add = async (name: string, sort: number, categories: [string, number][]) => {
      const groupId = ulid();
      await db.insert(s.categoryGroups).values({ id: groupId, planId, name, sort });
      for (const [category, place] of categories)
        await db.insert(s.categories).values({ id: ulid(), planId, groupId, name: category, sort: place });
    };
    await add("Savings", 2, [["Travel", 1]]);
    await add("Everyday", 1, [
      ["Dining out", 2],
      ["Pets", 1],
      ["Groceries", 1],
    ]);
    const { counted, trips } = tripsCounted();
    const groups = await categoryList(counted, planId);
    expect(groups.map((g) => [g.name, g.categories.map((c) => c.name)])).toEqual([
      ["Everyday", ["Groceries", "Pets", "Dining out"]],
      ["Savings", ["Travel"]],
    ]);
    expect(trips).toEqual({ batches: 1, alone: 0 });
  });
});
