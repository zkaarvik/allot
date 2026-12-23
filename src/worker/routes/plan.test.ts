import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { addMonths, DEFAULT_TIME_ZONE, todayIn, monthOf } from "../../domain/months";
import { DEV_SEED, seedDevData } from "../devSeed";
import { monthView } from "../queries/month";
import { apiCall, type Json, db } from "../test/api";

const THIS_MONTH = monthOf(todayIn(DEFAULT_TIME_ZONE, Date.now()));

let planId: string;

/** Calls the API as Sam, in development, against this test's plan. */
const api = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => apiCall(method, `/api/plans/${planId}${path}`, body, { headers });

/** A fresh plan in Sam's household for each test (made-up data). */
beforeEach(async () => {
  await seedDevData(db);
  planId = ulid();
  await db.insert(s.plans).values({ id: planId, householdId: DEV_SEED.household.id, name: "Test plan", personName: "Sam" });
});

async function basics() {
  const chequing = (await api("POST", "/accounts", { name: "Chequing", kind: "chequing", startingBalance: 200000, date: `${THIS_MONTH}-01` })).body.value.id as string;
  const group = (await api("POST", "/groups", { name: "Everyday" })).body.value.id as string;
  const groceries = (await api("POST", "/categories", { groupId: group, name: "Groceries" })).body.value.id as string;
  const dining = (await api("POST", "/categories", { groupId: group, name: "Dining out" })).body.value.id as string;
  return { chequing, group, groceries, dining };
}

describe("the plan API", () => {
  it("assigns money and shows it in the month", async () => {
    const { groceries } = await basics();
    const res = await api("PUT", `/months/${THIS_MONTH}/assigned/${groceries}`, { amount: 60000 });
    expect(res.status).toBe(200);
    expect(res.body.activityId).toEqual(expect.any(String));

    const month = (await api("GET", `/months/${THIS_MONTH}`)).body;
    expect(month.waiting).toBe(140000);
    const row = month.groups.flatMap((g: Json) => g.categories).find((c: Json) => c.id === groceries);
    expect(row).toMatchObject({ name: "Groceries", assigned: 60000, available: 60000, funded: 1 });
  });

  it("counts transactions that need a category, and keeps them out of Waiting for a job until month end", async () => {
    const { chequing } = await basics();
    const date = `${THIS_MONTH}-01`;
    await api("POST", "/transactions", { accountId: chequing, date, lines: [{ categoryId: null, amount: -1899 }] });
    await api("POST", "/transactions", { accountId: chequing, date, lines: [{ categoryId: null, amount: -4521 }] });
    const month = (await api("GET", `/months/${THIS_MONTH}`)).body;
    expect(month.needCategory).toEqual({ count: 2, total: -6420 });
    expect(month).toMatchObject({ uncategorised: -6420, uncategorisedAvailable: -6420, waiting: 200000 });
    const later = (await api("GET", `/months/2099-01`)).body;
    // Today's figure in every month: this month's uncategorised spending hasn't come out of it yet.
    expect(later).toMatchObject({ uncategorisedAvailable: 0, waiting: 200000 });
  });

  it("rebuilds the stored totals, changing nothing when they're already right", async () => {
    const { groceries } = await basics();
    await api("PUT", `/months/${THIS_MONTH}/assigned/${groceries}`, { amount: 60000 });
    await db.delete(s.categoryMonths).where(eq(s.categoryMonths.planId, planId));
    expect((await api("POST", "/totals/rebuild")).body.rowsChanged).toBeGreaterThan(0);
    expect((await api("POST", "/totals/rebuild")).body.rowsChanged).toBe(0);
    expect((await api("GET", `/months/${THIS_MONTH}`)).body.waiting).toBe(140000);
  });

  it("carries a category's money into a later month nothing has been stored for", async () => {
    const { groceries } = await basics();
    await api("PUT", `/months/${THIS_MONTH}/assigned/${groceries}`, { amount: 60000 });
    const later = (await api("GET", `/months/2099-01`)).body;
    const row = later.groups.flatMap((g: Json) => g.categories).find((c: Json) => c.id === groceries);
    expect(row).toMatchObject({ assigned: 0, available: 60000 });
    expect(later.waiting).toBe(140000);
  });

  it("lists accounts with balances, and a register page with lines", async () => {
    const { chequing, groceries } = await basics();
    await api("POST", "/transactions", {
      accountId: chequing,
      date: `${THIS_MONTH}-02`,
      payee: "Costco",
      lines: [
        { categoryId: groceries, amount: -8000 },
        { categoryId: null, amount: -1500 },
      ],
    });
    const accounts = (await api("GET", "/accounts")).body.accounts;
    expect(accounts).toEqual([expect.objectContaining({ name: "Chequing", balance: 190500, clearedBalance: 200000, toApprove: 0 })]);

    const page = (await api("GET", `/transactions?accountId=${chequing}&limit=1`)).body;
    expect(page.transactions).toHaveLength(1);
    expect(page.transactions[0]).toMatchObject({ payee: "Costco", amount: -9500 });
    expect(page.transactions[0].lines).toHaveLength(2);
    const next = (await api("GET", `/transactions?accountId=${chequing}&cursor=${encodeURIComponent(page.nextCursor)}`)).body;
    expect(next.transactions.map((t: Json) => t.payee)).toEqual(["Starting balance"]);
    expect(next.nextCursor).toBeNull();
  });

  it("shows a transfer's other account and category on both sides", async () => {
    const { chequing, groceries } = await basics();
    const tfsa = (await api("POST", "/accounts", { name: "TFSA", kind: "investment", onBudget: false, startingBalance: 0 })).body.value.id as string;
    await api("POST", "/transfers", { fromAccountId: chequing, toAccountId: tfsa, amount: 50000, date: `${THIS_MONTH}-03`, categoryId: groceries });

    const [out] = (await api("GET", `/transactions?accountId=${chequing}&limit=1`)).body.transactions;
    expect(out).toMatchObject({ amount: -50000, transferAccountId: tfsa, lines: [expect.objectContaining({ categoryId: groceries })] });
    const into = (await api("GET", `/transactions?accountId=${tfsa}`)).body.transactions.find((t: Json) => t.amount === 50000);
    expect(into).toMatchObject({ transferAccountId: chequing, transferCategoryId: groceries, lines: [expect.objectContaining({ categoryId: null })] });
  });

  it("undoes a change from the activity list", async () => {
    const { groceries } = await basics();
    await api("PUT", `/months/${THIS_MONTH}/assigned/${groceries}`, { amount: 60000 });
    const [latest] = (await api("GET", "/activity")).body.entries;
    expect(latest).toMatchObject({ summary: expect.stringContaining("Assigned $600.00 to Groceries"), actor: "Sam", canUndo: true });
    expect((await api("POST", `/activity/${latest.id}/undo`)).status).toBe(200);
    expect((await api("GET", `/months/${THIS_MONTH}`)).body.waiting).toBe(200000);
    const [undo, original] = (await api("GET", "/activity")).body.entries;
    expect(undo.canUndo).toBe(false);
    expect(original).toMatchObject({ canUndo: false, undone: true, undoneBy: undo.id, undoneAt: undo.at });
  });

  it("says who made a change, and what an everyday one was about", async () => {
    const { chequing, groceries } = await basics();
    await api("PUT", `/months/${THIS_MONTH}/assigned/${groceries}`, { amount: 100 });
    await api("PUT", `/months/${THIS_MONTH}/assigned/${groceries}`, { amount: 0 });
    const made = await api("POST", "/transactions", { accountId: chequing, date: `${THIS_MONTH}-03`, lines: [{ categoryId: groceries, amount: -1234 }] });
    await api("PUT", `/transactions/${made.body.value.id}/cleared`, { cleared: true });
    const entries = (await api("GET", "/activity?limit=4")).body.entries;
    expect(entries.map((e: Json) => [e.action, e.subject, e.mine])).toEqual([
      ["transaction.cleared", `cleared:${made.body.value.id}`, true],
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
    const first = await api("POST", "/transactions", body, headers);
    const second = await api("POST", "/transactions", body, headers);
    expect(second.body).toEqual(first.body);
    const page = (await api("GET", `/transactions?accountId=${chequing}`)).body;
    expect(page.transactions).toHaveLength(2);
  });

  it("replays an undo instead of saying it's already undone", async () => {
    const { groceries } = await basics();
    const { activityId } = (await api("PUT", `/months/${THIS_MONTH}/assigned/${groceries}`, { amount: 100 })).body;
    const headers = { "Idempotency-Key": "undo-retry-0001" };
    const first = await api("POST", `/activity/${activityId}/undo`, undefined, headers);
    const second = await api("POST", `/activity/${activityId}/undo`, undefined, headers);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
  });

  it("refuses a malformed Idempotency-Key", async () => {
    await basics();
    const res = await api("POST", "/groups", { name: "Bills" }, { "Idempotency-Key": "no spaces allowed" });
    expect(res).toMatchObject({ status: 422, body: { error: { code: "idempotency_key_invalid" } } });
  });
});

describe("errors", () => {
  it("answers bad input with 422 and the field that's wrong", async () => {
    const res = await api("POST", "/accounts", { name: "Visa", kind: "credit_card", startingBalance: 12.5 });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ code: "invalid_input", message: expect.stringContaining("startingBalance") });
  });

  it("passes a service's own error through with its status", async () => {
    const { chequing } = await basics();
    const res = await api("POST", "/transfers", { fromAccountId: chequing, toAccountId: chequing, amount: 100, date: `${THIS_MONTH}-01` });
    expect(res).toMatchObject({ status: 422, body: { error: { code: "same_account", message: "Choose two different accounts." } } });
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
    for (const [method, path] of [
      ["GET", `/months/${THIS_MONTH}`],
      ["GET", "/accounts"],
      ["POST", "/groups"],
    ] as const) {
      const res = await api(method, path, method === "POST" ? { name: "Sneaky" } : undefined);
      expect(res).toMatchObject({ status: 404, body: { error: { code: "plan_not_found" } } });
    }
  });

  it("won't undo a change from another plan through this plan's address", async () => {
    const { groceries } = await basics();
    const { activityId } = (await api("PUT", `/months/${THIS_MONTH}/assigned/${groceries}`, { amount: 100 })).body;
    planId = DEV_SEED.plans[1].id;
    const res = await api("POST", `/activity/${activityId}/undo`);
    expect(res).toMatchObject({ status: 404, body: { error: { code: "activity_not_found" } } });
  });
});

describe("what's waiting for a job", () => {
  it("counts what's assigned in any month: before the plan's first, far ahead, moved, and taken back", async () => {
    const { groceries, dining } = await basics();
    const expectWaiting = async (amount: number) => {
      const rows = await db.select().from(s.assignments).where(eq(s.assignments.planId, planId));
      expect(200000 - rows.reduce((total, r) => total + r.amount, 0)).toBe(amount);
      for (const month of [-15, 0, 1, 20]) expect((await api("GET", `/months/${addMonths(THIS_MONTH, month)}`)).body.waiting).toBe(amount);
    };
    const assign = (month: number, category: string, amount: number) => api("PUT", `/months/${addMonths(THIS_MONTH, month)}/assigned/${category}`, { amount });
    await expectWaiting(200000);
    await assign(0, groceries, 10000);
    await assign(-14, dining, 2000);
    await assign(14, groceries, 30000);
    await expectWaiting(158000);

    await api("POST", `/months/${THIS_MONTH}/moves`, { fromCategoryId: groceries, toCategoryId: dining, amount: 4000 });
    await expectWaiting(158000);
    const last = await assign(14, groceries, 0);
    await expectWaiting(188000);
    await api("POST", `/activity/${last.body.activityId}/undo`);
    await expectWaiting(158000);
  });
});

describe("the plan screen's trips to the database", () => {
  it("reads a month in one batch", async () => {
    let batches = 0;
    let alone = 0;
    const counted = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch") return (statements: D1PreparedStatement[]) => (batches++, target.batch(statements));
        if (key === "prepare")
          return (query: string) => {
            const statement = target.prepare(query);
            const bind = statement.bind.bind(statement);
            statement.bind = (...values: unknown[]) => {
              const bound = bind(...values);
              const raw = bound.raw.bind(bound);
              bound.raw = ((options: never) => (alone++, raw(options))) as typeof bound.raw;
              return bound;
            };
            return statement;
          };
        return Reflect.get(target, key) as unknown;
      },
    });
    await monthView(drizzle(counted, { schema: s }), planId, "2026-12", "2026-12");
    await monthView(drizzle(counted, { schema: s }), planId, "2027-03", "2026-12");
    expect({ batches, alone }).toEqual({ batches: 2, alone: 0 });
  });
});
