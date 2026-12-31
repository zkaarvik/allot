import { eq } from "drizzle-orm";
import { parseResponse } from "hono/client";
import { beforeAll, describe, expect, it } from "vitest";
import { addMonths, DEFAULT_TIME_ZONE, todayIn } from "../../domain/months";
import * as s from "../../db/schema";
import { DEV_SEED, seedDevData } from "../devSeed";
import { api, apiAs, db, planApi, sam } from "../test/api";

const rileysApi = apiAs(DEV_SEED.users[1]);
const [samPlan, rileyPlan] = DEV_SEED.plans;

const { mappings, "settlement-account": settlementAccount } = api.sharing.plans[":planId"];

const accounts: Record<string, string> = {};
const groceries: Record<string, string> = {};
let sharedGroceries: string;
let sharedDining: string;
const tabName = "Everyday expenses";

/** A shared purchase in one plan, ticked To share; returns its item id. */
async function sharedSpend(planId: string, amount: number, categoryId: string | null = groceries[planId]!) {
  const made = await parseResponse(
    planApi.transactions.$post({
      param: { planId },
      json: {
        accountId: accounts[planId]!,
        date: "2026-12-10",
        payee: "Costco",
        lines: [{ categoryId, amount: -amount }],
      },
    }),
  );
  const page = (await parseResponse(planApi.transactions.$get({ param: { planId }, query: {} }))).transactions;
  const line = page.find((t) => t.id === made.value.id)!.lines[0]!;
  await parseResponse(planApi.shared.$post({ param: { planId }, json: { lineIds: [line.id] } }));
  return (await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, line.id) }))!.id;
}

const view = (planId: string = samPlan.id, as = api) =>
  parseResponse(as.plans[":planId"].settle.$get({ param: { planId } }));

beforeAll(async () => {
  await seedDevData(db);
  await parseResponse(api.sharing.pairs.$post({ json: { planAId: samPlan.id, planBId: rileyPlan.id } }));
  const made = (await parseResponse(api.sharing.categories.$post({ json: { names: ["Groceries", "Dining out"] } })))
    .sharedCategories;
  sharedGroceries = made.find((c) => c.name === "Groceries")!.id;
  sharedDining = made.find((c) => c.name === "Dining out")!.id;
  for (const plan of [samPlan, rileyPlan]) {
    accounts[plan.id] = (
      await parseResponse(
        planApi.accounts.$post({
          param: { planId: plan.id },
          json: { name: "Chequing", kind: "chequing", startingBalance: 100000, date: "2026-12-01" },
        }),
      )
    ).value.id;
    const group = await parseResponse(planApi.groups.$post({ param: { planId: plan.id }, json: { name: "Everyday" } }));
    groceries[plan.id] = (
      await parseResponse(
        planApi.categories.$post({ param: { planId: plan.id }, json: { groupId: group.value.id, name: "Food" } }),
      )
    ).value.id;
    await parseResponse(
      mappings.$put({
        param: { planId: plan.id },
        json: { import: [{ categoryId: groceries[plan.id]!, sharedCategoryId: sharedGroceries }] },
      }),
    );
  }
});

describe("the Settle up screen", () => {
  it("shows both plans' To share items, and the same view from either plan", async () => {
    const mine = await sharedSpend(samPlan.id, 5000);
    const theirs = await sharedSpend(rileyPlan.id, 3000);
    const fromSam = await view();
    expect(fromSam.planA.id).toBe(samPlan.id);
    expect(fromSam.toShare.map((i) => i.id)).toEqual(expect.arrayContaining([mine, theirs]));
    expect(fromSam.toShare.find((i) => i.id === mine)).toMatchObject({
      payerPlanId: samPlan.id,
      sharedAmount: 5000,
      accountName: "Chequing",
      categoryName: "Food",
      sharedCategoryId: sharedGroceries,
    });
    expect(fromSam.tabs).toEqual([expect.objectContaining({ name: tabName, isDefault: true, items: [] })]);
    expect(await view(rileyPlan.id, rileysApi)).toEqual(fromSam);
    expect(await parseResponse(planApi.settle.count.$get({ param: { planId: samPlan.id } }))).toEqual({
      sharing: true,
      toShare: 2,
    });
  });

  it("adds all to the default tab, leaving items that need a shared category", async () => {
    const unmapped = await sharedSpend(samPlan.id, 1200, null);
    const res = await parseResponse(planApi.settle["add-all"].$post({ param: { planId: samPlan.id }, json: {} }));
    expect(res.summary).toBe(`Added 2 items to the ${tabName} tab; 1 item needs a shared category`);
    const v = await view();
    expect(v.toShare.map((i) => i.id)).toEqual([unmapped]);
    expect(v.tabs[0]!.items).toHaveLength(2);
    // Adding the unmapped one straight is refused until it has a category; Riley chooses it.
    expect(
      await (
        await planApi.settle.move.$post({
          param: { planId: samPlan.id },
          json: { itemIds: [unmapped], tabId: v.tabs[0]!.id },
        })
      ).json(),
    ).toMatchObject({ error: { code: "shared_category_required" } });
    expect(
      (
        await parseResponse(
          rileysApi.plans[":planId"].shared[":itemId"].$patch({
            param: { planId: rileyPlan.id, itemId: unmapped },
            json: { sharedCategoryId: sharedDining, payerShareBps: 0 },
          }),
        )
      ).summary,
    ).toBe("Changed a shared $12.00 at Costco (0% for Sam)");
    expect(
      (
        await parseResponse(
          rileysApi.plans[":planId"].settle.move.$post({
            param: { planId: rileyPlan.id },
            json: { itemIds: [unmapped], tabId: v.tabs[0]!.id },
          }),
        )
      ).summary,
    ).toBe(`Added 1 item to the ${tabName} tab`);
    expect((await parseResponse(planApi.settle.count.$get({ param: { planId: samPlan.id } }))).toShare).toBe(0);
  });

  it("moves items to another open tab and back off, with Undo", async () => {
    const tab = (
      await parseResponse(planApi.settle.tabs.$post({ param: { planId: samPlan.id }, json: { name: "Japan trip" } }))
    ).value;
    const [first] = (await view()).tabs[0]!.items;
    const moved = await parseResponse(
      planApi.settle.move.$post({ param: { planId: samPlan.id }, json: { itemIds: [first!.id], tabId: tab.id } }),
    );
    expect(moved.summary).toBe("Moved 1 item to the Japan trip tab");
    expect((await view()).tabs.find((t) => t.id === tab.id)!.items.map((i) => i.id)).toEqual([first!.id]);
    // The tab with something on it can't be removed.
    expect(
      await (
        await planApi.settle.tabs[":tabId"].$patch({
          param: { planId: samPlan.id, tabId: tab.id },
          json: { remove: true },
        })
      ).json(),
    ).toMatchObject({ error: { code: "tab_not_empty" } });
    const off = await parseResponse(
      planApi.settle.move.$post({ param: { planId: samPlan.id }, json: { itemIds: [first!.id], tabId: null } }),
    );
    expect(off.summary).toBe("Took 1 item off the tab");
    await parseResponse(
      planApi.activity[":activityId"].undo.$post({ param: { planId: samPlan.id, activityId: off.activityId } }),
    );
    expect((await view()).tabs.find((t) => t.id === tab.id)!.items).toHaveLength(1);
    await parseResponse(
      planApi.settle.move.$post({ param: { planId: samPlan.id }, json: { itemIds: [first!.id], tabId: null } }),
    );
    expect(
      (
        await planApi.settle.tabs[":tabId"].$patch({
          param: { planId: samPlan.id, tabId: tab.id },
          json: { remove: true },
        })
      ).status,
    ).toBe(200);
    expect((await view()).tabs.map((t) => t.name)).toEqual([tabName]);
  });

  it("refuses a new or changed name that another open tab has, whatever its capitals", async () => {
    const param = { planId: samPlan.id };
    const taken = {
      error: { code: "tab_exists", message: `There's already a tab called ${tabName}. Choose another name.` },
    };
    const again = await planApi.settle.tabs.$post({ param, json: { name: tabName.toUpperCase() } });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject(taken);

    const { id: tabId } = (await parseResponse(planApi.settle.tabs.$post({ param, json: { name: "Cabin" } }))).value;
    const change = (json: { name?: string; remove?: boolean }) =>
      planApi.settle.tabs[":tabId"].$patch({ param: { ...param, tabId }, json });
    expect(await (await change({ name: tabName })).json()).toMatchObject(taken);
    // Its own name isn't taken.
    expect((await change({ name: "cabin" })).status).toBe(200);
    expect((await change({ remove: true })).status).toBe(200);
    expect((await view()).tabs.map((t) => t.name)).toEqual([tabName]);
  });

  it("keeps the default tab, and refuses a settled item", async () => {
    const v = await view();
    expect(
      await (
        await planApi.settle.tabs[":tabId"].$patch({
          param: { planId: samPlan.id, tabId: v.tabs[0]!.id },
          json: { remove: true },
        })
      ).json(),
    ).toMatchObject({ error: { code: "default_tab" } });
    const settled = await sharedSpend(samPlan.id, 700);
    const pairId = v.pair.id;
    await db
      .insert(s.tabs)
      .values({ id: "01JTESTSETTLEDTAB000000000", sharingPairId: pairId, name: "Old", status: "closed", closedAt: 1 });
    await db.update(s.sharedItems).set({ tabId: "01JTESTSETTLEDTAB000000000" }).where(eq(s.sharedItems.id, settled));
    expect(
      await (
        await planApi.settle.move.$post({ param: { planId: samPlan.id }, json: { itemIds: [settled], tabId: null } })
      ).json(),
    ).toMatchObject({ error: { code: "shared_settled" } });
    expect(
      await (
        await planApi.settle.move.$post({
          param: { planId: samPlan.id },
          json: { itemIds: [settled], tabId: "01JTESTSETTLEDTAB000000000" },
        })
      ).json(),
    ).toMatchObject({ error: { code: "tab_closed" } });
    // Settled items aren't on the screen.
    expect(JSON.stringify(await view())).not.toContain(settled);
  });

  it("keeps a shared category while something in it isn't settled, and lets nothing in once it's archived", async () => {
    const { sharedCategories } = await parseResponse(api.sharing.categories.$post({ json: { names: ["Trips"] } }));
    const param = { sharedCategoryId: sharedCategories[0]!.id };
    const category = api.sharing.categories[":sharedCategoryId"];
    const itemId = await sharedSpend(samPlan.id, 1200);
    const putIn = (sharedCategoryId: string) =>
      planApi.shared[":itemId"].$patch({ param: { planId: samPlan.id, itemId }, json: { sharedCategoryId } });
    const refused = async () => {
      const res = await category.$patch({ param, json: { archived: true } });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: { code: "shared_category_in_use" } });
    };
    await parseResponse(putIn(param.sharedCategoryId));
    await refused();
    const tabId = (await view()).tabs.find((t) => t.isDefault)!.id;
    await parseResponse(
      planApi.settle.move.$post({ param: { planId: samPlan.id }, json: { itemIds: [itemId], tabId } }),
    );
    await refused();
    // Settled: a closed tab doesn't hold it.
    await db.update(s.tabs).set({ status: "closed" }).where(eq(s.tabs.id, tabId));
    await parseResponse(category.$patch({ param, json: { archived: true } }));
    await db.update(s.tabs).set({ status: "open" }).where(eq(s.tabs.id, tabId));

    // One already in it can still change otherwise, but once it's moved out it can't go back.
    await parseResponse(putIn(param.sharedCategoryId));
    await parseResponse(putIn(sharedGroceries));
    const back = await putIn(param.sharedCategoryId);
    expect(back.status).toBe(409);
    expect(await back.json()).toMatchObject({ error: { code: "shared_category_archived" } });
  });

  it("answers 404 for a plan that doesn't share", async () => {
    const alone = await parseResponse(api.plans.$post({ json: { name: "Solo", personName: "Sam", currency: "CAD" } }));
    expect(await (await planApi.settle.$get({ param: { planId: alone.plan.id } })).json()).toMatchObject({
      error: { code: "not_sharing" },
    });
    expect(await parseResponse(planApi.settle.count.$get({ param: { planId: alone.plan.id } }))).toEqual({
      sharing: false,
      toShare: 0,
    });
  });
});

describe("what each category is owed, on the plan", () => {
  it("counts unsettled items as settling would, for this month only, and stops once settled", async () => {
    const month = todayIn(DEFAULT_TIME_ZONE, Date.now()).slice(0, 7);
    const plans: { id: string; food: string; fun: string; account: string }[] = [];
    for (const personName of ["Robin", "Jamie"]) {
      const id = (
        await parseResponse(api.plans.$post({ json: { name: `${personName}'s plan`, personName, currency: "CAD" } }))
      ).plan.id;
      const account = (
        await parseResponse(
          planApi.accounts.$post({
            param: { planId: id },
            json: { name: "Chequing", kind: "chequing", startingBalance: 100000, date: `${month}-01` },
          }),
        )
      ).value.id;
      const groupId = (await parseResponse(planApi.groups.$post({ param: { planId: id }, json: { name: "Everyday" } })))
        .value.id;
      const food = (
        await parseResponse(planApi.categories.$post({ param: { planId: id }, json: { groupId, name: "Food" } }))
      ).value.id;
      const fun = (
        await parseResponse(planApi.categories.$post({ param: { planId: id }, json: { groupId, name: "Fun" } }))
      ).value.id;
      await parseResponse(
        mappings.$put({
          param: { planId: id },
          json: { import: [{ categoryId: food, sharedCategoryId: sharedGroceries }] },
        }),
      );
      await parseResponse(settlementAccount.$put({ param: { planId: id }, json: { accountId: account } }));
      accounts[id] = account;
      plans.push({ id, food, fun, account });
    }
    const [mine, theirs] = plans as [(typeof plans)[number], (typeof plans)[number]];
    await parseResponse(api.sharing.pairs.$post({ json: { planAId: mine.id, planBId: theirs.id } }));
    const owed = async (planId: string, m = month) => {
      const { groups } = await parseResponse(planApi.months[":month"].$get({ param: { planId, month: m } }));
      return Object.fromEntries(
        groups
          .flatMap((g) => g.categories)
          .filter((c) => c.owed !== 0)
          .map((c) => [c.name, c.owed]),
      );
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
    // The other plan has no category for it, and owes the same.
    const other = await parseResponse(planApi.months[":month"].$get({ param: { planId: theirs.id, month } }));
    expect(other.owedUnplaced).toEqual([{ sharedCategoryId: null, name: "", amount: -600 }]);
    await parseResponse(
      planApi.shared[":itemId"].$patch({
        param: { planId: mine.id, itemId: unmapped },
        json: { sharedCategoryId: sharedGroceries },
      }),
    );
    expect(await owed(mine.id)).toEqual({ Food: 1600 });

    // With two categories matched to the shared one and neither chosen for settling, it says there's nowhere for it to go.
    const unplaced = async () =>
      (await parseResponse(planApi.months[":month"].$get({ param: { planId: mine.id, month } }))).owedUnplaced;
    expect(await unplaced()).toEqual([]);
    await parseResponse(
      mappings.$put({
        param: { planId: mine.id },
        json: { import: [{ categoryId: mine.fun, sharedCategoryId: sharedGroceries }] },
      }),
    );
    expect(await owed(mine.id)).toEqual({});
    expect(await unplaced()).toEqual([{ sharedCategoryId: sharedGroceries, name: "Groceries", amount: 1600 }]);
    await parseResponse(
      mappings.$put({
        param: { planId: mine.id },
        json: { settlement: [{ sharedCategoryId: sharedGroceries, categoryId: mine.food }] },
      }),
    );
    expect(await unplaced()).toEqual([]);

    // On a tab the amount is the same, and settling brings exactly that much in.
    await parseResponse(planApi.settle["add-all"].$post({ param: { planId: mine.id }, json: {} }));
    expect(await owed(mine.id)).toEqual({ Food: 1600 });
    const tab = (await view(mine.id)).tabs[0]!;
    // Not while either plan follows YNAB, which wouldn't have the settlement (technical design §10.6).
    for (const plan of plans) {
      await db.insert(s.ynabImports).values({
        planId: plan.id,
        ynabPlanName: "Y",
        ynabPlanId: "y",
        figures: "{}",
        importedAt: 1,
        importedBy: sam.id,
      });
      const refused = await planApi.settle.tabs[":tabId"].settle.$post({
        param: { planId: mine.id, tabId: tab.id },
        json: { netA: 1600 },
      });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ error: { code: "following_ynab" } });
      await db.delete(s.ynabImports).where(eq(s.ynabImports.planId, plan.id));
    }
    expect(
      (
        await planApi.settle.tabs[":tabId"].settle.$post({
          param: { planId: mine.id, tabId: tab.id },
          json: { netA: 1600 },
        })
      ).status,
    ).toBeLessThan(300);
    expect(await owed(mine.id)).toEqual({});
  });
});
