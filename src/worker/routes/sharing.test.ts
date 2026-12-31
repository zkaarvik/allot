import { parseResponse } from "hono/client";
import { beforeAll, describe, expect, it } from "vitest";
import { DEV_SEED, seedDevData } from "../devSeed";
import { api, db, planApi } from "../test/api";

const [samPlan, rileyPlan] = DEV_SEED.plans;

const { sharing } = api;
const pair = sharing.pairs[":pairId"];
const sharedCategory = sharing.categories[":sharedCategoryId"];
const { mappings, "settlement-account": settlementAccount } = sharing.plans[":planId"];
const { accounts, categories, groups } = planApi;

const setup = () => parseResponse(sharing.$get());

async function spendingCategory(planId: string, name: string) {
  const group = await parseResponse(groups.$post({ param: { planId }, json: { name: `${name} group` } }));
  const category = await parseResponse(
    categories.$post({ param: { planId }, json: { groupId: group.value.id, name } }),
  );
  return category.value.id;
}

let pairId: string;

beforeAll(async () => {
  await seedDevData(db);
  const made = await sharing.pairs.$post({ json: { planAId: samPlan.id, planBId: rileyPlan.id } });
  expect(made.status).toBe(201);
  pairId = (await parseResponse(made)).pair.id;
});

describe("the sharing pair", () => {
  it("starts at 50/50 with an open default tab", async () => {
    expect((await setup()).pairs).toEqual([
      expect.objectContaining({
        id: pairId,
        planAId: samPlan.id,
        planBId: rileyPlan.id,
        usualSplitPlanId: null,
        usualSplitBps: 5000,
        defaultTabId: expect.any(String),
      }),
    ]);
  });

  it("refuses the same two plans again, either way round, and a plan with itself", async () => {
    const again = await sharing.pairs.$post({ json: { planAId: rileyPlan.id, planBId: samPlan.id } });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: { code: "pair_exists" } });
    const itself = await sharing.pairs.$post({ json: { planAId: samPlan.id, planBId: samPlan.id } });
    expect(await itself.json()).toMatchObject({ error: { code: "same_plan" } });
  });

  it("refuses plans in different currencies", async () => {
    const usd = await parseResponse(api.plans.$post({ json: { name: "Dollars", personName: "Sam", currency: "USD" } }));
    const res = await sharing.pairs.$post({ json: { planAId: samPlan.id, planBId: usd.plan.id } });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { code: "currency_mismatch" } });
  });

  it("sets the usual split for one plan, and stores 50/50 one way", async () => {
    const param = { pairId };
    const sixty = await parseResponse(
      pair.$put({ param, json: { usualSplitPlanId: samPlan.id, usualSplitBps: 6000 } }),
    );
    expect(sixty.pair).toMatchObject({ usualSplitPlanId: samPlan.id, usualSplitBps: 6000 });
    const half = await parseResponse(
      pair.$put({ param, json: { usualSplitPlanId: rileyPlan.id, usualSplitBps: 5000 } }),
    );
    expect(half.pair).toMatchObject({ usualSplitPlanId: null, usualSplitBps: 5000 });
    const outside = await pair.$put({ param, json: { usualSplitPlanId: "nope", usualSplitBps: 4000 } });
    expect(await outside.json()).toMatchObject({ error: { code: "plan_not_in_pair" } });
    expect((await pair.$put({ param, json: { usualSplitPlanId: null, usualSplitBps: 10_001 } })).status).toBe(422);
  });
});

describe("shared categories and mappings", () => {
  it("adds shared categories once each, case aside", async () => {
    const made = await sharing.categories.$post({ json: { names: ["Groceries", "Dining out", "groceries"] } });
    expect(made.status).toBe(201);
    expect((await parseResponse(made)).sharedCategories.map((c) => c.name)).toEqual(["Groceries", "Dining out"]);
    const again = await sharing.categories.$post({ json: { names: ["GROCERIES"] } });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: { code: "shared_category_exists" } });
  });

  it("renames and archives a shared category", async () => {
    const made = await parseResponse(sharing.categories.$post({ json: { names: ["Utilites"] } }));
    const param = { sharedCategoryId: made.sharedCategories[0]!.id };
    const renamed = await parseResponse(sharedCategory.$patch({ param, json: { name: "Utilities" } }));
    expect(renamed.sharedCategory.name).toBe("Utilities");
    expect((await sharedCategory.$patch({ param, json: { name: "Groceries" } })).status).toBe(409);
    const archived = await parseResponse(sharedCategory.$patch({ param, json: { archived: true } }));
    expect(archived.sharedCategory.archived).toBe(true);
  });

  it("clears both plans' matches with one that's archived, and brings it back when it's added again", async () => {
    const made = await parseResponse(sharing.categories.$post({ json: { names: ["Hobbys"] } }));
    const sharedCategoryId = made.sharedCategories[0]!.id;
    const matched = async () => (await setup()).mappings.filter((m) => m.sharedCategoryId === sharedCategoryId);
    const own: Record<string, string> = {};
    for (const plan of [samPlan, rileyPlan]) {
      const categoryId = (own[plan.id] = await spendingCategory(plan.id, "Hobbies"));
      await parseResponse(
        mappings.$put({
          param: { planId: plan.id },
          json: { import: [{ categoryId, sharedCategoryId }], settlement: [{ categoryId, sharedCategoryId }] },
        }),
      );
    }
    expect(await matched()).toHaveLength(4);
    await parseResponse(sharedCategory.$patch({ param: { sharedCategoryId }, json: { archived: true } }));
    expect(await matched()).toEqual([]);

    // Another plan's page may still show it.
    const late = await mappings.$put({
      param: { planId: rileyPlan.id },
      json: { import: [{ categoryId: own[rileyPlan.id]!, sharedCategoryId }] },
    });
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ error: { code: "shared_category_archived" } });

    const again = await parseResponse(sharing.categories.$post({ json: { names: ["hobbys", "Pets"] } }));
    expect(again.sharedCategories[0]).toMatchObject({ id: sharedCategoryId, name: "hobbys", archived: false });
    const now = (await setup()).sharedCategories;
    expect(now.filter((c) => /^hobbys$/i.test(c.name))).toEqual([
      expect.objectContaining({ id: sharedCategoryId, name: "hobbys", archived: false }),
    ]);
    expect(now.find((c) => c.name === "Pets")).toMatchObject({ archived: false });
  });

  it("maps a plan's categories both ways, replacing and clearing", async () => {
    const shared = (await setup()).sharedCategories;
    const groceries = shared.find((c) => c.name === "Groceries")!.id;
    const dining = shared.find((c) => c.name === "Dining out")!.id;
    const food = await spendingCategory(samPlan.id, "Food");
    const costco = await spendingCategory(samPlan.id, "Costco");

    const param = { planId: samPlan.id };
    const set = await parseResponse(
      mappings.$put({
        param,
        json: {
          import: [
            { categoryId: food, sharedCategoryId: groceries },
            { categoryId: costco, sharedCategoryId: groceries },
          ],
          settlement: [{ sharedCategoryId: groceries, categoryId: food }],
        },
      }),
    );
    expect(set.changed).toBe(3);
    // Food is shared as Dining out now, and Costco no longer shared.
    await parseResponse(
      mappings.$put({
        param,
        json: {
          import: [
            { categoryId: food, sharedCategoryId: dining },
            { categoryId: costco, sharedCategoryId: null },
          ],
        },
      }),
    );
    const sams = (await setup()).mappings.filter((m) => m.planId === samPlan.id);
    expect(sams).toEqual(
      expect.arrayContaining([
        { planId: samPlan.id, kind: "import", categoryId: food, sharedCategoryId: dining },
        { planId: samPlan.id, kind: "settlement", categoryId: food, sharedCategoryId: groceries },
      ]),
    );
    expect(sams).toHaveLength(2);
  });

  it("maps only the plan's own spending categories", async () => {
    const [groceries] = (await setup()).sharedCategories;
    const rileys = await spendingCategory(rileyPlan.id, "Riley's food");
    const res = await mappings.$put({
      param: { planId: samPlan.id },
      json: { import: [{ categoryId: rileys, sharedCategoryId: groceries!.id }] },
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { code: "category_not_mappable" } });
  });
});

describe("the settlement account", () => {
  it("takes an open budget account in the plan, and refuses a tracking one", async () => {
    const param = { planId: samPlan.id };
    const chequing = await parseResponse(
      accounts.$post({ param, json: { name: "Chequing", kind: "chequing", startingBalance: 0, date: "2026-12-01" } }),
    );
    const house = await parseResponse(
      accounts.$post({ param, json: { name: "House", kind: "other_asset", startingBalance: 0, date: "2026-12-01" } }),
    );
    const set = await parseResponse(settlementAccount.$put({ param, json: { accountId: chequing.value.id } }));
    expect(set).toEqual({ settlementAccountId: chequing.value.id });
    expect((await setup()).settlementAccounts[samPlan.id]).toBe(chequing.value.id);

    const tracking = await settlementAccount.$put({ param, json: { accountId: house.value.id } });
    expect(await tracking.json()).toMatchObject({ error: { code: "account_tracking" } });
    const elsewhere = await settlementAccount.$put({
      param: { planId: rileyPlan.id },
      json: { accountId: chequing.value.id },
    });
    expect(elsewhere.status).toBe(404);
    expect(await parseResponse(settlementAccount.$put({ param, json: { accountId: null } }))).toEqual({
      settlementAccountId: null,
    });
  });
});
