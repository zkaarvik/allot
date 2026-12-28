import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { parseResponse } from "hono/client";
import { testClient } from "hono/testing";
import { beforeEach, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { createApp } from "../app";
import { makeAccess, TEST_ACCESS } from "../test/accessKeys";

const db = drizzle(env.DB, { schema: s });
const productionEnv = {
  ...env,
  ENVIRONMENT: "production",
  ACCESS_TEAM_DOMAIN: TEST_ACCESS.teamDomain,
  ACCESS_AUD: TEST_ACCESS.audience,
};

const access = await makeAccess();
const app = createApp({ accessKeys: access.keys });

/** The API as whoever Cloudflare Access says has this email sees it. */
const as = (email: string) =>
  testClient(app, productionEnv, undefined, {
    headers: async () => ({ "Cf-Access-Jwt-Assertion": await access.token({ email }) }),
  }).api;
const samsApi = as("sam@allot.test");
const rileysApi = as("riley@allot.test");

const household = { bankCountry: "CA", timeZone: "America/Toronto" };
const sam = { name: "Sam", plan: { name: "Sam's plan", currency: "CAD" }, household };
const riley = {
  name: "Riley",
  plan: { name: "Riley's plan", currency: "CAD" },
  household: { bankCountry: "US", timeZone: "America/New_York" },
};

// Every test starts as a new install does: with nothing in the database.
beforeEach(async () => {
  await db.batch([
    db.delete(s.idempotencyKeys),
    db.delete(s.activityLog),
    db.delete(s.planRevisions),
    db.delete(s.planMonths),
    db.delete(s.categoryMonths),
    db.delete(s.categories),
    db.delete(s.categoryGroups),
    db.delete(s.users),
    db.delete(s.plans),
    db.delete(s.households),
  ]);
});

describe("the first person", () => {
  it("makes the household, their plan and themselves", async () => {
    expect(await (await samsApi.me.$get()).json()).toMatchObject({ error: { code: "unknown_user" } });
    expect(await parseResponse(samsApi.setup.$get())).toEqual({ email: "sam@allot.test", joining: null });

    const made = await as("SAM@allot.test").setup.$post({ json: sam });
    expect(made.status).toBe(201);
    const { planId } = await parseResponse(made);
    const me = await parseResponse(samsApi.me.$get());
    expect(me).toMatchObject({
      user: { name: "Sam", email: "sam@allot.test" },
      household,
      plans: [{ id: planId, name: "Sam's plan", personName: "Sam", currency: "CAD" }],
      defaultPlanId: planId,
    });
    const activity = await parseResponse(samsApi.plans[":planId"].activity.$get({ param: { planId }, query: {} }));
    expect(activity.entries[0]!.summary).toContain("Made Sam's plan");
  });

  it("adds nothing when something is wrong", async () => {
    for (const [change, code] of [
      [{ plan: { name: "Odd", currency: "XXX" } }, "currency_unknown"],
      [{ household: { ...household, bankCountry: "ZZ" } }, "bank_country_unknown"],
      [{ household: { ...household, timeZone: "Mars/Base" } }, "time_zone_unknown"],
      [{ name: " " }, "invalid_input"],
      [{ plan: { id: "nothing" } }, "plan_taken"],
    ] as const) {
      const res = await samsApi.setup.$post({ json: { ...sam, ...change } });
      expect(await res.json()).toMatchObject({ error: { code } });
    }
    expect(await db.$count(s.households)).toBe(0);
    expect(await db.$count(s.plans)).toBe(0);
  });
});

describe("someone new after that", () => {
  it("joins the household with a plan of their own, leaving its settings alone", async () => {
    await parseResponse(samsApi.setup.$post({ json: sam }));
    expect(await parseResponse(rileysApi.setup.$get())).toEqual({
      email: "riley@allot.test",
      joining: { people: ["Sam"], plans: [], currency: "CAD" },
    });
    const made = await parseResponse(rileysApi.setup.$post({ json: riley }));
    const me = await parseResponse(rileysApi.me.$get());
    expect(me).toMatchObject({ household, defaultPlanId: made.planId });
    expect(me.plans).toHaveLength(2);
    expect(await db.$count(s.households)).toBe(1);
  });

  it("can take a plan already made for them, but not someone's own", async () => {
    const samsPlan = (await parseResponse(samsApi.setup.$post({ json: sam }))).planId;
    const waiting = (
      await parseResponse(samsApi.plans.$post({ json: { name: "Riley's plan", personName: "Riley", currency: "CAD" } }))
    ).plan.id;
    expect((await parseResponse(rileysApi.setup.$get())).joining!.plans).toEqual([
      { id: waiting, name: "Riley's plan", personName: "Riley" },
    ]);
    expect(await (await rileysApi.setup.$post({ json: { ...riley, plan: { id: samsPlan } } })).json()).toMatchObject({
      error: { code: "plan_taken" },
    });
    expect(await parseResponse(rileysApi.setup.$post({ json: { ...riley, plan: { id: waiting } } }))).toEqual({
      planId: waiting,
    });
    expect(await parseResponse(rileysApi.me.$get())).toMatchObject({ defaultPlanId: waiting });
    expect(await db.$count(s.plans)).toBe(2);
  });

  it("ends up in one household when two people set up at the same moment", async () => {
    const both = await Promise.all([samsApi.setup.$post({ json: sam }), rileysApi.setup.$post({ json: riley })]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(await db.$count(s.households)).toBe(1);
    expect(await db.$count(s.users)).toBe(2);
  });

  it("is refused when it isn't clear which household to join", async () => {
    await db.insert(s.households).values([
      { id: "one", name: "One" },
      { id: "two", name: "Two" },
    ]);
    expect(await (await samsApi.setup.$get()).json()).toMatchObject({ error: { code: "household_unclear" } });
    expect(await (await samsApi.setup.$post({ json: sam })).json()).toMatchObject({
      error: { code: "household_unclear" },
    });
  });
});

it("sets someone up only once, even when sent twice at once", async () => {
  const both = await Promise.all([samsApi.setup.$post({ json: sam }), samsApi.setup.$post({ json: sam })]);
  expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  expect(await (await samsApi.setup.$get()).json()).toMatchObject({ error: { code: "already_set_up" } });
  expect(await db.$count(s.plans)).toBe(1);
});

it("needs Cloudflare Access", async () => {
  const res = await app.request(
    "/api/setup",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: "allot_dev_email=sam@allot.test" },
      body: JSON.stringify(sam),
    },
    productionEnv,
  );
  expect(res.status).toBe(403);
  expect(await db.$count(s.users)).toBe(0);
});

it("adds a new plan's categories in one change, which can be undone", async () => {
  const { planId } = await parseResponse(samsApi.setup.$post({ json: sam }));
  const added = await samsApi.plans[":planId"]["category-groups"].$post({
    param: { planId },
    json: {
      groups: [
        { name: "Bills", categories: ["Rent", "Phone"] },
        { name: "Everyday", categories: ["Groceries"] },
      ],
    },
  });
  expect(added.status).toBe(201);
  const { activityId, summary } = await parseResponse(added);
  expect(summary).toBe("Added 3 categories");
  const groups = async () =>
    (await parseResponse(samsApi.plans[":planId"].months[":month"].$get({ param: { planId, month: "2026-12" } })))
      .groups;
  expect((await groups()).map((g) => [g.name, g.categories.map((c) => c.name)])).toEqual([
    ["Bills", ["Rent", "Phone"]],
    ["Everyday", ["Groceries"]],
  ]);
  const undone = await samsApi.plans[":planId"].activity[":activityId"].undo.$post({ param: { planId, activityId } });
  expect(undone.status).toBe(200);
  expect(await groups()).toEqual([]);
});

it("fills a group that's already in the plan, with its new name", async () => {
  const { planId } = await parseResponse(samsApi.setup.$post({ json: sam }));
  const plan = samsApi.plans[":planId"];
  const { value: group } = await parseResponse(plan.groups.$post({ param: { planId }, json: { name: "nnj" } }));
  const { activityId } = await parseResponse(
    plan["category-groups"].$post({
      param: { planId },
      json: {
        groups: [
          { id: group.id, name: "Bills", categories: ["Rent", "Phone"] },
          { name: "Fun", categories: ["Hobbies"] },
        ],
      },
    }),
  );
  const groups = async () =>
    (await parseResponse(plan.months[":month"].$get({ param: { planId, month: "2026-12" } }))).groups.map((g) => [
      g.id === group.id,
      g.name,
      g.categories.map((c) => c.name),
    ]);
  expect(await groups()).toEqual([
    [true, "Bills", ["Rent", "Phone"]],
    [false, "Fun", ["Hobbies"]],
  ]);
  await parseResponse(plan.activity[":activityId"].undo.$post({ param: { planId, activityId } }));
  expect(await groups()).toEqual([[true, "nnj", []]]);
});
