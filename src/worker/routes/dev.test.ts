import { env } from "cloudflare:workers";
import { parseResponse } from "hono/client";
import { expect, it } from "vitest";
import { DEV_SEED, seedDevData } from "../devSeed";
import { api, db, planApi } from "../test/api";

const [samPlan, rileyPlan] = DEV_SEED.plans;

/** How many rows each table has. The activity keeps the household's own entries, such as who shares with whom. */
async function rowCounts() {
  const { results } = await env.DB.prepare(
    "select name from sqlite_master where type = 'table' and name not glob '_cf_*' and name not glob 'sqlite_*' and name <> 'activity_log'",
  ).all<{ name: string }>();
  const counts = await env.DB.batch<{ n: number }>(
    results.map(({ name }) => env.DB.prepare(`select count(*) as n from "${name}"`)),
  );
  return Object.fromEntries(results.map(({ name }, i) => [name, counts[i]!.results[0]!.n]));
}

it("starts the made-up budgets again after a tab has been settled and something else is shared", async () => {
  await seedDevData(db);
  await parseResponse(api.dev.seed.$post());
  const fresh = await rowCounts();

  await parseResponse(api.sharing.pairs.$post({ json: { planAId: samPlan.id, planBId: rileyPlan.id } }));
  const { sharedCategories } = await parseResponse(api.sharing.categories.$post({ json: { names: ["Food"] } }));
  const sharedCategoryId = sharedCategories[0]!.id;
  const groceries: Record<string, string> = {};
  for (const { id: planId } of DEV_SEED.plans) {
    const categories = await db.query.categories.findMany({ where: (c, { eq }) => eq(c.planId, planId) });
    const accounts = await db.query.accounts.findMany({ where: (a, { eq }) => eq(a.planId, planId) });
    const categoryId = categories.find((c) => c.name === "Groceries")!.id;
    groceries[planId] = categoryId;
    const plan = api.sharing.plans[":planId"];
    await parseResponse(
      plan.mappings.$put({
        param: { planId },
        json: { import: [{ categoryId, sharedCategoryId }], settlement: [{ sharedCategoryId, categoryId }] },
      }),
    );
    await parseResponse(
      plan["settlement-account"].$put({
        param: { planId },
        json: { accountId: accounts.find((a) => a.kind === "chequing")!.id },
      }),
    );
  }

  const param = { planId: samPlan.id };
  const { transactions } = await parseResponse(planApi.transactions.$get({ param, query: {} }));
  const [settled, toShare] = transactions.flatMap((t) => t.lines.filter((l) => l.categoryId === groceries[samPlan.id]));
  const share = (lineId: string) => parseResponse(planApi.shared.$post({ param, json: { lineIds: [lineId] } }));
  await share(settled!.id);
  await parseResponse(planApi.settle["add-all"].$post({ param, json: {} }));
  const tab = (await parseResponse(planApi.settle.$get({ param }))).tabs[0]!;
  const tabParam = { ...param, tabId: tab.id };
  const { result } = await parseResponse(planApi.settle.tabs[":tabId"].preview.$get({ param: tabParam }));
  await parseResponse(planApi.settle.tabs[":tabId"].settle.$post({ param: tabParam, json: { netA: result.netA } }));
  await share(toShare!.id);

  expect(await parseResponse(api.dev["reset-budgets"].$post())).toEqual({ reset: true });
  expect(await rowCounts()).toEqual(fresh);
});
