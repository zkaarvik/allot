import { beforeAll, describe, expect, it } from "vitest";
import { DEV_SEED, seedDevData } from "../devSeed";
import { apiCall, type Json, db } from "../test/api";

const [samPlan, rileyPlan] = DEV_SEED.plans;

/** Calls the API as Sam, in development. */
const api = (method: string, path: string, body?: unknown) => apiCall(method, `/api${path}`, body);

async function spendingCategory(planId: string, name: string) {
  const group = await api("POST", `/plans/${planId}/groups`, { name: `${name} group` });
  const category = await api("POST", `/plans/${planId}/categories`, { groupId: group.body.value.id, name });
  expect(category.status).toBe(201);
  return category.body.value.id as string;
}

let pairId: string;

beforeAll(async () => {
  await seedDevData(db);
  const made = await api("POST", "/sharing/pairs", { planAId: samPlan.id, planBId: rileyPlan.id });
  expect(made.status).toBe(201);
  pairId = made.body.pair.id;
});

describe("the sharing pair", () => {
  it("starts at 50/50 with an open default tab", async () => {
    const setup = (await api("GET", "/sharing")).body;
    expect(setup.pairs).toEqual([
      expect.objectContaining({ id: pairId, planAId: samPlan.id, planBId: rileyPlan.id, usualSplitPlanId: null, usualSplitBps: 5000, defaultTabId: expect.any(String) }),
    ]);
  });

  it("refuses the same two plans again, either way round, and a plan with itself", async () => {
    const again = await api("POST", "/sharing/pairs", { planAId: rileyPlan.id, planBId: samPlan.id });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("pair_exists");
    expect((await api("POST", "/sharing/pairs", { planAId: samPlan.id, planBId: samPlan.id })).body.error.code).toBe("same_plan");
  });

  it("refuses plans in different currencies", async () => {
    const usd = await api("POST", "/plans", { name: "Dollars", personName: "Sam", currency: "USD" });
    const res = await api("POST", "/sharing/pairs", { planAId: samPlan.id, planBId: usd.body.plan.id });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("currency_mismatch");
  });

  it("sets the usual split for one plan, and stores 50/50 one way", async () => {
    const sixty = await api("PUT", `/sharing/pairs/${pairId}`, { usualSplitPlanId: samPlan.id, usualSplitBps: 6000 });
    expect(sixty.body.pair).toMatchObject({ usualSplitPlanId: samPlan.id, usualSplitBps: 6000 });
    const half = await api("PUT", `/sharing/pairs/${pairId}`, { usualSplitPlanId: rileyPlan.id, usualSplitBps: 5000 });
    expect(half.body.pair).toMatchObject({ usualSplitPlanId: null, usualSplitBps: 5000 });
    expect((await api("PUT", `/sharing/pairs/${pairId}`, { usualSplitPlanId: "nope", usualSplitBps: 4000 })).body.error.code).toBe("plan_not_in_pair");
    expect((await api("PUT", `/sharing/pairs/${pairId}`, { usualSplitPlanId: null, usualSplitBps: 10_001 })).status).toBe(422);
  });
});

describe("shared categories and mappings", () => {
  it("adds shared categories once each, case aside", async () => {
    const made = await api("POST", "/sharing/categories", { names: ["Groceries", "Dining out", "groceries"] });
    expect(made.status).toBe(201);
    expect(made.body.sharedCategories.map((c: Json) => c.name)).toEqual(["Groceries", "Dining out"]);
    const again = await api("POST", "/sharing/categories", { names: ["GROCERIES"] });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("shared_category_exists");
  });

  it("renames and archives a shared category", async () => {
    const [made] = (await api("POST", "/sharing/categories", { names: ["Utilites"] })).body.sharedCategories;
    expect((await api("PATCH", `/sharing/categories/${made.id}`, { name: "Utilities" })).body.sharedCategory.name).toBe("Utilities");
    expect((await api("PATCH", `/sharing/categories/${made.id}`, { name: "Groceries" })).status).toBe(409);
    expect((await api("PATCH", `/sharing/categories/${made.id}`, { archived: true })).body.sharedCategory.archived).toBe(true);
  });

  it("maps a plan's categories both ways, replacing and clearing", async () => {
    const shared = (await api("GET", "/sharing")).body.sharedCategories as Json[];
    const groceries = shared.find((c) => c.name === "Groceries")!.id;
    const dining = shared.find((c) => c.name === "Dining out")!.id;
    const food = await spendingCategory(samPlan.id, "Food");
    const costco = await spendingCategory(samPlan.id, "Costco");

    const set = await api("PUT", `/sharing/plans/${samPlan.id}/mappings`, {
      import: [
        { categoryId: food, sharedCategoryId: groceries },
        { categoryId: costco, sharedCategoryId: groceries },
      ],
      settlement: [{ sharedCategoryId: groceries, categoryId: food }],
    });
    expect(set.body.changed).toBe(3);
    // Food is shared as Dining out now, and Costco no longer shared.
    await api("PUT", `/sharing/plans/${samPlan.id}/mappings`, {
      import: [
        { categoryId: food, sharedCategoryId: dining },
        { categoryId: costco, sharedCategoryId: null },
      ],
    });
    const mappings = ((await api("GET", "/sharing")).body.mappings as Json[]).filter((m) => m.planId === samPlan.id);
    expect(mappings).toEqual(
      expect.arrayContaining([
        { planId: samPlan.id, kind: "import", categoryId: food, sharedCategoryId: dining },
        { planId: samPlan.id, kind: "settlement", categoryId: food, sharedCategoryId: groceries },
      ]),
    );
    expect(mappings).toHaveLength(2);
  });

  it("maps only the plan's own spending categories", async () => {
    const [groceries] = (await api("GET", "/sharing")).body.sharedCategories as Json[];
    const rileys = await spendingCategory(rileyPlan.id, "Riley's food");
    const res = await api("PUT", `/sharing/plans/${samPlan.id}/mappings`, { import: [{ categoryId: rileys, sharedCategoryId: groceries!.id }] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("category_not_mappable");
  });
});

describe("the settlement account", () => {
  it("takes an open budget account in the plan, and refuses a tracking one", async () => {
    const chequing = await api("POST", `/plans/${samPlan.id}/accounts`, { name: "Chequing", kind: "chequing", startingBalance: 0, date: "2026-12-01" });
    const house = await api("POST", `/plans/${samPlan.id}/accounts`, { name: "House", kind: "other_asset", startingBalance: 0, date: "2026-12-01" });
    const set = await api("PUT", `/sharing/plans/${samPlan.id}/settlement-account`, { accountId: chequing.body.value.id });
    expect(set.body).toEqual({ settlementAccountId: chequing.body.value.id });
    expect((await api("GET", "/sharing")).body.settlementAccounts[samPlan.id]).toBe(chequing.body.value.id);

    const tracking = await api("PUT", `/sharing/plans/${samPlan.id}/settlement-account`, { accountId: house.body.value.id });
    expect(tracking.body.error.code).toBe("account_tracking");
    const elsewhere = await api("PUT", `/sharing/plans/${rileyPlan.id}/settlement-account`, { accountId: chequing.body.value.id });
    expect(elsewhere.status).toBe(404);
    expect((await api("PUT", `/sharing/plans/${samPlan.id}/settlement-account`, { accountId: null })).body).toEqual({ settlementAccountId: null });
  });
});
