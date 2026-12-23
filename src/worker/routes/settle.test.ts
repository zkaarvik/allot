import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { addMonths, DEFAULT_TIME_ZONE, todayIn } from "../../domain/months";
import * as s from "../../db/schema";
import { DEV_SEED, seedDevData } from "../devSeed";
import { apiCall, type Json, db, sam } from "../test/api";

const riley = DEV_SEED.users[1];
const [samPlan, rileyPlan] = DEV_SEED.plans;

const api = (method: string, path: string, body?: unknown, user: { id: string } = sam) => apiCall(method, `/api${path}`, body, { user });

const accounts: Record<string, string> = {};
const groceries: Record<string, string> = {};
let sharedGroceries: string;
let sharedDining: string;
const tabName = "Everyday expenses";

/** A shared purchase in one plan, ticked To share; returns its item id. */
async function sharedSpend(planId: string, amount: number, categoryId: string | null = groceries[planId]!) {
  const made = await api("POST", `/plans/${planId}/transactions`, { accountId: accounts[planId], date: "2026-12-10", payee: "Costco", lines: [{ categoryId, amount: -amount }] });
  const page = (await api("GET", `/plans/${planId}/transactions`)).body.transactions as Json[];
  const line = page.find((t) => t.id === made.body.value.id)!.lines[0];
  await api("POST", `/plans/${planId}/shared`, { lineIds: [line.id] });
  return (await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, line.id) }))!.id;
}

const view = async (planId: string = samPlan.id, user: { id: string } = sam) => (await api("GET", `/plans/${planId}/settle`, undefined, user)).body;

beforeAll(async () => {
  await seedDevData(db);
  await api("POST", "/sharing/pairs", { planAId: samPlan.id, planBId: rileyPlan.id });
  const made = (await api("POST", "/sharing/categories", { names: ["Groceries", "Dining out"] })).body.sharedCategories as Json[];
  sharedGroceries = made.find((c) => c.name === "Groceries")!.id;
  sharedDining = made.find((c) => c.name === "Dining out")!.id;
  for (const plan of [samPlan, rileyPlan]) {
    accounts[plan.id] = (await api("POST", `/plans/${plan.id}/accounts`, { name: "Chequing", kind: "chequing", startingBalance: 100000, date: "2026-12-01" })).body.value.id;
    const group = await api("POST", `/plans/${plan.id}/groups`, { name: "Everyday" });
    groceries[plan.id] = (await api("POST", `/plans/${plan.id}/categories`, { groupId: group.body.value.id, name: "Food" })).body.value.id;
    await api("PUT", `/sharing/plans/${plan.id}/mappings`, { import: [{ categoryId: groceries[plan.id], sharedCategoryId: sharedGroceries }] });
  }
});

describe("the Settle up screen", () => {
  it("shows both plans' To share items, and the same view from either plan", async () => {
    const mine = await sharedSpend(samPlan.id, 5000);
    const theirs = await sharedSpend(rileyPlan.id, 3000);
    const fromSam = await view();
    expect(fromSam.planA.id).toBe(samPlan.id);
    expect(fromSam.toShare.map((i: Json) => i.id)).toEqual(expect.arrayContaining([mine, theirs]));
    expect(fromSam.toShare.find((i: Json) => i.id === mine)).toMatchObject({ payerPlanId: samPlan.id, sharedAmount: 5000, accountName: "Chequing", categoryName: "Food", sharedCategoryId: sharedGroceries });
    expect(fromSam.tabs).toEqual([expect.objectContaining({ name: tabName, isDefault: true, items: [] })]);
    expect(await view(rileyPlan.id, riley)).toEqual(fromSam);
    expect((await api("GET", `/plans/${samPlan.id}/settle/count`)).body).toEqual({ sharing: true, toShare: 2 });
  });

  it("adds all to the default tab, leaving items that need a shared category", async () => {
    const unmapped = await sharedSpend(samPlan.id, 1200, null);
    const res = await api("POST", `/plans/${samPlan.id}/settle/add-all`);
    expect(res.body.summary).toBe(`Added 2 items to the ${tabName} tab; 1 item needs a shared category`);
    const v = await view();
    expect(v.toShare.map((i: Json) => i.id)).toEqual([unmapped]);
    expect(v.tabs[0].items).toHaveLength(2);
    // Adding the unmapped one straight is refused until it has a category; Riley chooses it.
    expect((await api("POST", `/plans/${samPlan.id}/settle/move`, { itemIds: [unmapped], tabId: v.tabs[0].id })).body.error.code).toBe("shared_category_required");
    expect((await api("PATCH", `/plans/${rileyPlan.id}/shared/${unmapped}`, { sharedCategoryId: sharedDining, payerShareBps: 0 }, riley)).body.summary).toBe("Changed a shared $12.00 (0% for Sam)");
    expect((await api("POST", `/plans/${rileyPlan.id}/settle/move`, { itemIds: [unmapped], tabId: v.tabs[0].id }, riley)).body.summary).toBe(`Added 1 item to the ${tabName} tab`);
    expect((await api("GET", `/plans/${samPlan.id}/settle/count`)).body.toShare).toBe(0);
  });

  it("moves items to another open tab and back off, with Undo", async () => {
    const tab = (await api("POST", `/plans/${samPlan.id}/settle/tabs`, { name: "Japan trip" })).body.value;
    const [first] = (await view()).tabs[0].items as Json[];
    const moved = await api("POST", `/plans/${samPlan.id}/settle/move`, { itemIds: [first!.id], tabId: tab.id });
    expect(moved.body.summary).toBe("Moved 1 item to the Japan trip tab");
    expect((await view()).tabs.find((t: Json) => t.id === tab.id).items.map((i: Json) => i.id)).toEqual([first!.id]);
    // The tab with something on it can't be removed.
    expect((await api("PATCH", `/plans/${samPlan.id}/settle/tabs/${tab.id}`, { remove: true })).body.error.code).toBe("tab_not_empty");
    const off = await api("POST", `/plans/${samPlan.id}/settle/move`, { itemIds: [first!.id], tabId: null });
    expect(off.body.summary).toBe("Took 1 item off the tab");
    await api("POST", `/plans/${samPlan.id}/activity/${off.body.activityId}/undo`);
    expect((await view()).tabs.find((t: Json) => t.id === tab.id).items).toHaveLength(1);
    await api("POST", `/plans/${samPlan.id}/settle/move`, { itemIds: [first!.id], tabId: null });
    expect((await api("PATCH", `/plans/${samPlan.id}/settle/tabs/${tab.id}`, { remove: true })).status).toBe(200);
    expect((await view()).tabs.map((t: Json) => t.name)).toEqual([tabName]);
  });

  it("keeps the default tab, and refuses a settled item", async () => {
    const v = await view();
    expect((await api("PATCH", `/plans/${samPlan.id}/settle/tabs/${v.tabs[0].id}`, { remove: true })).body.error.code).toBe("default_tab");
    const settled = await sharedSpend(samPlan.id, 700);
    const pairId = v.pair.id;
    await db.insert(s.tabs).values({ id: "01JTESTSETTLEDTAB000000000", sharingPairId: pairId, name: "Old", status: "closed", closedAt: 1 });
    await db.update(s.sharedItems).set({ tabId: "01JTESTSETTLEDTAB000000000" }).where(eq(s.sharedItems.id, settled));
    expect((await api("POST", `/plans/${samPlan.id}/settle/move`, { itemIds: [settled], tabId: null })).body.error.code).toBe("shared_settled");
    expect((await api("POST", `/plans/${samPlan.id}/settle/move`, { itemIds: [settled], tabId: "01JTESTSETTLEDTAB000000000" })).body.error.code).toBe("tab_closed");
    // Settled items aren't on the screen.
    expect(JSON.stringify(await view())).not.toContain(settled);
  });

  it("answers 404 for a plan that doesn't share", async () => {
    const alone = await api("POST", "/plans", { name: "Solo", personName: "Sam", currency: "CAD" });
    expect((await api("GET", `/plans/${alone.body.plan.id}/settle`)).body.error.code).toBe("not_sharing");
    expect((await api("GET", `/plans/${alone.body.plan.id}/settle/count`)).body).toEqual({ sharing: false, toShare: 0 });
  });
});

describe("what each category is owed, on the plan", () => {
  it("counts unsettled items as settling would, for this month only, and stops once settled", async () => {
    const month = todayIn(DEFAULT_TIME_ZONE, Date.now()).slice(0, 7);
    const plans: { id: string; food: string; fun: string; account: string }[] = [];
    for (const personName of ["Robin", "Jamie"]) {
      const id = (await api("POST", "/plans", { name: `${personName}'s plan`, personName, currency: "CAD" })).body.plan.id;
      const account = (await api("POST", `/plans/${id}/accounts`, { name: "Chequing", kind: "chequing", startingBalance: 100000, date: `${month}-01` })).body.value.id;
      const groupId = (await api("POST", `/plans/${id}/groups`, { name: "Everyday" })).body.value.id;
      const food = (await api("POST", `/plans/${id}/categories`, { groupId, name: "Food" })).body.value.id;
      const fun = (await api("POST", `/plans/${id}/categories`, { groupId, name: "Fun" })).body.value.id;
      await api("PUT", `/sharing/plans/${id}/mappings`, { import: [{ categoryId: food, sharedCategoryId: sharedGroceries }] });
      await api("PUT", `/sharing/plans/${id}/settlement-account`, { accountId: account });
      accounts[id] = account;
      plans.push({ id, food, fun, account });
    }
    const [mine, theirs] = plans as [(typeof plans)[number], (typeof plans)[number]];
    await api("POST", "/sharing/pairs", { planAId: mine.id, planBId: theirs.id });
    const owed = async (planId: string, m = month) => {
      const { groups } = (await api("GET", `/plans/${planId}/months/${m}`)).body;
      return Object.fromEntries((groups as Json[]).flatMap((g) => g.categories).filter((c: Json) => c.owed !== 0).map((c: Json) => [c.name, c.owed]));
    };
    expect(await owed(mine.id)).toEqual({});

    // Still to share: half of 50.00, less half of the 30.00 the other plan paid.
    await sharedSpend(mine.id, 5000, mine.food);
    await sharedSpend(theirs.id, 3000, theirs.food);
    expect(await owed(mine.id)).toEqual({ Food: 1000 });
    expect(await owed(theirs.id)).toEqual({ Food: -1000 });
    expect(await owed(mine.id, addMonths(month, 1))).toEqual({});

    // With no shared category yet, an item counts in the category it was spent from.
    const unmapped = await sharedSpend(mine.id, 1200, mine.fun);
    expect(await owed(mine.id)).toEqual({ Food: 1000, Fun: 600 });
    await api("PATCH", `/plans/${mine.id}/shared/${unmapped}`, { sharedCategoryId: sharedGroceries });
    expect(await owed(mine.id)).toEqual({ Food: 1600 });

    // With two categories matched to the shared one and neither chosen for settling, it says there's nowhere for it to go.
    const unplaced = async () => (await api("GET", `/plans/${mine.id}/months/${month}`)).body.owedUnplaced;
    expect(await unplaced()).toEqual([]);
    await api("PUT", `/sharing/plans/${mine.id}/mappings`, { import: [{ categoryId: mine.fun, sharedCategoryId: sharedGroceries }] });
    expect(await owed(mine.id)).toEqual({});
    expect(await unplaced()).toEqual([{ sharedCategoryId: sharedGroceries, name: "Groceries", amount: 1600 }]);
    await api("PUT", `/sharing/plans/${mine.id}/mappings`, { settlement: [{ sharedCategoryId: sharedGroceries, categoryId: mine.food }] });
    expect(await unplaced()).toEqual([]);

    // On a tab the amount is the same, and settling brings exactly that much in.
    await api("POST", `/plans/${mine.id}/settle/add-all`);
    expect(await owed(mine.id)).toEqual({ Food: 1600 });
    const tab = (await view(mine.id)).tabs[0];
    // Not while either plan follows YNAB, which wouldn't have the settlement (technical design §10.6).
    for (const plan of plans) {
      await db.insert(s.ynabImports).values({ planId: plan.id, ynabPlanName: "Y", ynabPlanId: "y", figures: "{}", importedAt: 1, importedBy: sam.id });
      expect(await api("POST", `/plans/${mine.id}/settle/tabs/${tab.id}/settle`, { netA: 1600 })).toMatchObject({ status: 409, body: { error: { code: "following_ynab" } } });
      await db.delete(s.ynabImports).where(eq(s.ynabImports.planId, plan.id));
    }
    expect((await api("POST", `/plans/${mine.id}/settle/tabs/${tab.id}/settle`, { netA: 1600 })).status).toBeLessThan(300);
    expect(await owed(mine.id)).toEqual({});
  });
});
