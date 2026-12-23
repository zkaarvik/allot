import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { DEV_SEED, seedDevData } from "../devSeed";
import { apiCall, type Json, db } from "../test/api";

const [samPlan, rileyPlan] = DEV_SEED.plans;
const plan = `/plans/${samPlan.id}`;

const api = (method: string, path: string, body?: unknown) => apiCall(method, `/api${path}`, body);

let accountId: string;
let groceries: string;
let sharedGroceries: string;
let tabId: string;

async function spend(amount: number, lines?: { categoryId: string | null; amount: number }[]) {
  const res = await api("POST", `${plan}/transactions`, {
    accountId,
    date: "2026-12-10",
    payee: "Costco",
    lines: lines ?? [{ categoryId: groceries, amount: -amount }],
  });
  expect(res.status).toBe(201);
  const page = (await api("GET", `${plan}/transactions?accountId=${accountId}`)).body.transactions as Json[];
  return page.find((t) => t.id === res.body.value.id)!;
}

async function row(transactionId: string) {
  const page = (await api("GET", `${plan}/transactions?accountId=${accountId}`)).body.transactions as Json[];
  return page.find((t) => t.id === transactionId)!;
}

beforeAll(async () => {
  await seedDevData(db);
  const pair = await api("POST", "/sharing/pairs", { planAId: samPlan.id, planBId: rileyPlan.id });
  await api("PUT", `/sharing/pairs/${pair.body.pair.id}`, { usualSplitPlanId: samPlan.id, usualSplitBps: 6000 });
  tabId = (await api("GET", "/sharing")).body.pairs[0].defaultTabId;
  accountId = (await api("POST", `${plan}/accounts`, { name: "Chequing", kind: "chequing", startingBalance: 100000, date: "2026-12-01" })).body.value.id;
  const group = await api("POST", `${plan}/groups`, { name: "Everyday" });
  groceries = (await api("POST", `${plan}/categories`, { groupId: group.body.value.id, name: "Groceries" })).body.value.id;
  sharedGroceries = (await api("POST", "/sharing/categories", { names: ["Groceries"] })).body.sharedCategories[0].id;
  await api("PUT", `/sharing/plans/${samPlan.id}/mappings`, { import: [{ categoryId: groceries, sharedCategoryId: sharedGroceries }] });
});

/** Puts an item on the default tab directly; the Settle up screen does this in step 4. */
async function putOnTab(itemId: string, tab: string | null = tabId) {
  await db.update(s.sharedItems).set({ tabId: tab }).where(eq(s.sharedItems.id, itemId));
}

describe("ticking a line as shared", () => {
  it("makes a To share item at the usual split, in the mapped shared category", async () => {
    const t = await spend(5000);
    const line = t.lines[0];
    expect(line.shared).toBeNull();
    const res = await api("POST", `${plan}/shared`, { lineIds: [line.id] });
    expect(res.status).toBe(201);
    expect(res.body.summary).toBe("Marked $50.00 at Costco as shared");
    const after = (await row(t.id)).lines[0];
    expect(after.shared).toMatchObject({ state: "to_share", sharedAmount: 5000, payerShareBps: 6000, sharedCategoryId: sharedGroceries });
    // Ticking again changes nothing.
    expect((await api("POST", `${plan}/shared`, { lineIds: [line.id] })).body.value.shared).toBe(0);
  });

  it("shares part of a line, and refuses more than the whole", async () => {
    const t = await spend(10000);
    expect((await api("POST", `${plan}/shared`, { lineIds: [t.lines[0].id], sharedAmount: 12000 })).body.error.code).toBe("shared_amount_invalid");
    await api("POST", `${plan}/shared`, { lineIds: [t.lines[0].id], sharedAmount: 4000, payerShareBps: 0 });
    expect((await row(t.id)).lines[0].shared).toMatchObject({ sharedAmount: 4000, payerShareBps: 0 });
  });

  it("shares a refund as a negative cost", async () => {
    const t = await spend(0, [{ categoryId: groceries, amount: 2240 }]);
    await api("POST", `${plan}/shared`, { lineIds: [t.lines[0].id] });
    expect((await row(t.id)).lines[0].shared).toMatchObject({ sharedAmount: -2240 });
  });

  it("refuses a transfer", async () => {
    const savings = (await api("POST", `${plan}/accounts`, { name: "Savings", kind: "savings", startingBalance: 0, date: "2026-12-01" })).body.value.id;
    const transfer = await api("POST", `${plan}/transfers`, { fromAccountId: accountId, toAccountId: savings, amount: 1000, date: "2026-12-10" });
    const t = await row(transfer.body.value.from.id);
    expect((await api("POST", `${plan}/shared`, { lineIds: [t.lines[0].id] })).body.error.code).toBe("is_transfer");
  });

  it("is undone like any other change", async () => {
    const t = await spend(1500);
    const res = await api("POST", `${plan}/shared`, { lineIds: [t.lines[0].id] });
    expect((await api("POST", `${plan}/activity/${res.body.activityId}/undo`)).status).toBe(200);
    expect((await row(t.id)).lines[0].shared).toBeNull();
  });
});

describe("sharing a transaction as it's added", () => {
  const add = (body: Json) => api("POST", `${plan}/transactions`, { accountId, date: "2026-12-10", payee: "Costco", shared: true, ...body });

  it("makes its lines To share in the same write, which one Undo takes back", async () => {
    const res = await add({
      lines: [
        { categoryId: groceries, amount: -4000 },
        { categoryId: null, amount: -1000 },
        { categoryId: null, amount: 0 },
      ],
    });
    expect(res.status).toBe(201);
    const lines = (await row(res.body.value.id)).lines as Json[];
    const shared = (amount: number) => lines.find((l) => l.amount === amount)!.shared;
    expect(shared(-4000)).toMatchObject({ state: "to_share", sharedAmount: 4000, payerShareBps: 6000, sharedCategoryId: sharedGroceries });
    expect(shared(-1000)).toMatchObject({ state: "to_share", sharedAmount: 1000, sharedCategoryId: null });
    // A line of zero has nothing to share.
    expect(shared(0)).toBeNull();

    expect((await api("POST", `${plan}/activity/${res.body.activityId}/undo`)).status).toBe(200);
    const left = await db.select().from(s.sharedItems).where(eq(s.sharedItems.lineId, lines[0]!.id));
    expect(left).toEqual([]);
  });

  it("refuses one in a tracking account, or of zero, and adds nothing", async () => {
    const house = (await api("POST", `${plan}/accounts`, { name: "House", kind: "investment", onBudget: false, startingBalance: 0, date: "2026-12-01" })).body.value.id;
    expect((await add({ accountId: house, lines: [{ categoryId: null, amount: -1000 }] })).body.error.code).toBe("tracking_account");
    expect((await add({ lines: [{ categoryId: groceries, amount: 0 }] })).body.error.code).toBe("shared_amount_zero");
    const inHouse = (await api("GET", `${plan}/transactions?accountId=${house}`)).body.transactions as Json[];
    expect(inHouse.filter((t) => t.payee === "Costco")).toEqual([]);
  });
});

describe("unticking and changing", () => {
  it("unticks a To share item, and refuses one on a tab or settled", async () => {
    const t = await spend(3000);
    const lineIds = [t.lines[0].id];
    await api("POST", `${plan}/shared`, { lineIds });
    const itemId = (await row(t.id)).lines[0].shared.id;
    await putOnTab(itemId);
    expect((await api("POST", `${plan}/shared/remove`, { lineIds })).body.error.code).toBe("shared_on_tab");
    await putOnTab(itemId, null);
    expect((await api("POST", `${plan}/shared/remove`, { lineIds })).body.value.unshared).toBe(1);
    expect((await row(t.id)).lines[0].shared).toBeNull();
  });

  it("changes the split and the shared part", async () => {
    const t = await spend(8000);
    await api("POST", `${plan}/shared`, { lineIds: [t.lines[0].id] });
    const itemId = (await row(t.id)).lines[0].shared.id;
    const res = await api("PATCH", `${plan}/shared/${itemId}`, { payerShareBps: 5000, sharedAmount: 6000 });
    expect(res.body.summary).toBe("Changed a shared $60.00 (50/50)");
    expect((await row(t.id)).lines[0].shared).toMatchObject({ sharedAmount: 6000, payerShareBps: 5000 });
  });

  it("filters the register by shared state", async () => {
    const t = await spend(4200);
    await api("POST", `${plan}/shared`, { lineIds: [t.lines[0].id] });
    await putOnTab((await row(t.id)).lines[0].shared.id);
    const onTab = (await api("GET", `${plan}/transactions?shared=on_tab`)).body.transactions as Json[];
    expect(onTab.map((x) => x.id)).toEqual([t.id]);
    const toShare = (await api("GET", `${plan}/transactions?shared=to_share`)).body.transactions as Json[];
    expect(toShare.length).toBeGreaterThan(0);
    expect(toShare.every((x) => x.lines.some((l: Json) => l.shared?.state === "to_share"))).toBe(true);
    expect((await api("GET", `${plan}/transactions?shared=settled`)).body.transactions).toEqual([]);
    await putOnTab((await row(t.id)).lines[0].shared.id, null);
  });
});

describe("editing a shared transaction", () => {
  it("keeps the line and its item, following a new amount when the whole line is shared", async () => {
    const t = await spend(5000);
    await api("POST", `${plan}/shared`, { lineIds: [t.lines[0].id] });
    const edit = await api("PUT", `${plan}/transactions/${t.id}`, { accountId, date: "2026-12-11", payee: "Save-On", lines: [{ categoryId: groceries, amount: -6200 }] });
    expect(edit.status).toBe(200);
    const after = await row(t.id);
    expect(after.lines[0].id).toBe(t.lines[0].id);
    expect(after.lines[0].shared).toMatchObject({ sharedAmount: 6200 });
    const item = await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, t.lines[0].id) });
    expect(item).toMatchObject({ date: "2026-12-11", description: "Save-On", originalAmount: 6200 });
  });

  it("keeps a partial share that still fits, and makes it whole when it doesn't", async () => {
    const t = await spend(10000);
    await api("POST", `${plan}/shared`, { lineIds: [t.lines[0].id], sharedAmount: 4000 });
    await api("PUT", `${plan}/transactions/${t.id}`, { accountId, date: "2026-12-10", lines: [{ id: t.lines[0].id, categoryId: groceries, amount: -9000 }] });
    expect((await row(t.id)).lines[0].shared.sharedAmount).toBe(4000);
    await api("PUT", `${plan}/transactions/${t.id}`, { accountId, date: "2026-12-10", lines: [{ id: t.lines[0].id, categoryId: groceries, amount: -3000 }] });
    expect((await row(t.id)).lines[0].shared.sharedAmount).toBe(3000);
  });

  it("drops a To share item with its split line, and refuses when it's on a tab", async () => {
    const t = await spend(0, [
      { categoryId: groceries, amount: -3000 },
      { categoryId: groceries, amount: -2000 },
    ]);
    const [first, second] = t.lines;
    await api("POST", `${plan}/shared`, { lineIds: [second.id] });
    const itemId = (await row(t.id)).lines.find((l: Json) => l.id === second.id).shared.id;
    await putOnTab(itemId);
    const refused = await api("PUT", `${plan}/transactions/${t.id}`, { accountId, date: "2026-12-10", lines: [{ id: first.id, categoryId: groceries, amount: -5000 }] });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("shared_on_tab");
    await putOnTab(itemId, null);
    const done = await api("PUT", `${plan}/transactions/${t.id}`, { accountId, date: "2026-12-10", lines: [{ id: first.id, categoryId: groceries, amount: -5000 }] });
    expect(done.status).toBe(200);
    expect(await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.id, itemId) })).toBeUndefined();
    // Undo puts the line and its item back.
    expect((await api("POST", `${plan}/activity/${done.body.activityId}/undo`)).status).toBe(200);
    expect((await row(t.id)).lines.find((l: Json) => l.id === second.id).shared).toMatchObject({ state: "to_share" });
  });

  it("refuses to change a settled line's amount, but not its date", async () => {
    const t = await spend(2500);
    await api("POST", `${plan}/shared`, { lineIds: [t.lines[0].id] });
    const itemId = (await row(t.id)).lines[0].shared.id;
    const pairId = (await api("GET", "/sharing")).body.pairs[0].id;
    const closed = "01JTESTCLOSEDTAB0000000000";
    await db.insert(s.tabs).values({ id: closed, sharingPairId: pairId, name: "Old", status: "closed", closedAt: 1 }).onConflictDoNothing();
    await putOnTab(itemId, closed);
    const amount = await api("PUT", `${plan}/transactions/${t.id}`, { accountId, date: "2026-12-10", lines: [{ categoryId: groceries, amount: -2600 }] });
    expect(amount.body.error.code).toBe("shared_settled");
    const date = await api("PUT", `${plan}/transactions/${t.id}`, { accountId, date: "2026-12-12", lines: [{ categoryId: groceries, amount: -2500 }] });
    expect(date.status).toBe(200);
    expect(await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.id, itemId) })).toMatchObject({ date: "2026-12-10" });
    expect((await api("DELETE", `${plan}/transactions/${t.id}`)).body.error.code).toBe("shared_settled");
  });

  it("deleting a transaction drops its To share item, and undo brings it back", async () => {
    const t = await spend(1200);
    await api("POST", `${plan}/shared`, { lineIds: [t.lines[0].id] });
    const res = await api("DELETE", `${plan}/transactions/${t.id}`);
    expect(res.status).toBe(200);
    expect(await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, t.lines[0].id) })).toBeUndefined();
    await api("POST", `${plan}/activity/${res.body.activityId}/undo`);
    expect((await row(t.id)).lines[0].shared).toMatchObject({ state: "to_share" });
  });
});
