import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { createApp } from "../app";
import { makeAccess, TEST_ACCESS } from "../test/accessKeys";

const db = drizzle(env.DB, { schema: s });
const productionEnv = { ...env, ENVIRONMENT: "production", ACCESS_TEAM_DOMAIN: TEST_ACCESS.teamDomain, ACCESS_AUD: TEST_ACCESS.audience };

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const access = await makeAccess();
const app = createApp({ accessKeys: access.keys });

/** Calls the API as whoever Cloudflare Access says has this email. */
async function api(email: string, method: string, path: string, body?: unknown) {
  const res = await app.request(
    `/api${path}`,
    {
      method,
      headers: { "Cf-Access-Jwt-Assertion": await access.token({ email }), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    },
    productionEnv,
  );
  return { status: res.status, body: (await res.json()) as Json };
}

const household = { bankCountry: "CA", timeZone: "America/Toronto" };
const sam = { name: "Sam", plan: { name: "Sam's plan", currency: "CAD" }, household };
const riley = { name: "Riley", plan: { name: "Riley's plan", currency: "CAD" }, household: { bankCountry: "US", timeZone: "America/New_York" } };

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
    expect((await api("sam@allot.test", "GET", "/me")).body.error.code).toBe("unknown_user");
    expect((await api("sam@allot.test", "GET", "/setup")).body).toEqual({ email: "sam@allot.test", joining: null });

    const made = await api("SAM@allot.test", "POST", "/setup", sam);
    expect(made.status).toBe(201);
    const me = await api("sam@allot.test", "GET", "/me");
    expect(me.body).toMatchObject({
      user: { name: "Sam", email: "sam@allot.test" },
      household,
      plans: [{ id: made.body.planId, name: "Sam's plan", personName: "Sam", currency: "CAD" }],
      defaultPlanId: made.body.planId,
    });
    const activity = await api("sam@allot.test", "GET", `/plans/${made.body.planId}/activity`);
    expect(activity.body.entries[0].summary).toContain("Made Sam's plan");
  });

  it("adds nothing when something is wrong", async () => {
    for (const [change, code] of [
      [{ plan: { name: "Odd", currency: "XXX" } }, "currency_unknown"],
      [{ household: { ...household, bankCountry: "ZZ" } }, "bank_country_unknown"],
      [{ household: { ...household, timeZone: "Mars/Base" } }, "time_zone_unknown"],
      [{ name: " " }, "invalid_input"],
      [{ plan: { id: "nothing" } }, "plan_taken"],
    ] as const) {
      const res = await api("sam@allot.test", "POST", "/setup", { ...sam, ...change });
      expect(res.body.error?.code).toBe(code);
    }
    expect(await db.$count(s.households)).toBe(0);
    expect(await db.$count(s.plans)).toBe(0);
  });
});

describe("someone new after that", () => {
  it("joins the household with a plan of their own, leaving its settings alone", async () => {
    await api("sam@allot.test", "POST", "/setup", sam);
    expect((await api("riley@allot.test", "GET", "/setup")).body).toEqual({ email: "riley@allot.test", joining: { people: ["Sam"], plans: [], currency: "CAD" } });
    const made = await api("riley@allot.test", "POST", "/setup", riley);
    const me = await api("riley@allot.test", "GET", "/me");
    expect(me.body).toMatchObject({ household, defaultPlanId: made.body.planId });
    expect(me.body.plans).toHaveLength(2);
    expect(await db.$count(s.households)).toBe(1);
  });

  it("can take a plan already made for them, but not someone's own", async () => {
    const samsPlan = (await api("sam@allot.test", "POST", "/setup", sam)).body.planId;
    const waiting = (await api("sam@allot.test", "POST", "/plans", { name: "Riley's plan", personName: "Riley", currency: "CAD" })).body.plan.id;
    expect((await api("riley@allot.test", "GET", "/setup")).body.joining.plans).toEqual([{ id: waiting, name: "Riley's plan", personName: "Riley" }]);
    expect((await api("riley@allot.test", "POST", "/setup", { ...riley, plan: { id: samsPlan } })).body.error.code).toBe("plan_taken");
    expect((await api("riley@allot.test", "POST", "/setup", { ...riley, plan: { id: waiting } })).body).toEqual({ planId: waiting });
    expect((await api("riley@allot.test", "GET", "/me")).body).toMatchObject({ defaultPlanId: waiting });
    expect(await db.$count(s.plans)).toBe(2);
  });

  it("ends up in one household when two people set up at the same moment", async () => {
    const both = await Promise.all([api("sam@allot.test", "POST", "/setup", sam), api("riley@allot.test", "POST", "/setup", riley)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(await db.$count(s.households)).toBe(1);
    expect(await db.$count(s.users)).toBe(2);
  });

  it("is refused when it isn't clear which household to join", async () => {
    await db.insert(s.households).values([{ id: "one", name: "One" }, { id: "two", name: "Two" }]);
    expect((await api("sam@allot.test", "GET", "/setup")).body.error.code).toBe("household_unclear");
    expect((await api("sam@allot.test", "POST", "/setup", sam)).body.error.code).toBe("household_unclear");
  });
});

it("sets someone up only once, even when sent twice at once", async () => {
  const both = await Promise.all([api("sam@allot.test", "POST", "/setup", sam), api("sam@allot.test", "POST", "/setup", sam)]);
  expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  expect((await api("sam@allot.test", "GET", "/setup")).body.error.code).toBe("already_set_up");
  expect(await db.$count(s.plans)).toBe(1);
});

it("needs Cloudflare Access", async () => {
  const res = await app.request("/api/setup", { method: "POST", headers: { "Content-Type": "application/json", Cookie: "allot_dev_email=sam@allot.test" }, body: JSON.stringify(sam) }, productionEnv);
  expect(res.status).toBe(403);
  expect(await db.$count(s.users)).toBe(0);
});

it("adds a new plan's categories in one change, which can be undone", async () => {
  const { planId } = (await api("sam@allot.test", "POST", "/setup", sam)).body;
  const added = await api("sam@allot.test", "POST", `/plans/${planId}/category-groups`, {
    groups: [{ name: "Bills", categories: ["Rent", "Phone"] }, { name: "Everyday", categories: ["Groceries"] }],
  });
  expect(added.status).toBe(201);
  expect(added.body.summary).toBe("Added 3 categories");
  const groups = async () => (await api("sam@allot.test", "GET", `/plans/${planId}/months/2026-12`)).body.groups as Json[];
  expect((await groups()).map((g) => [g.name, g.categories.map((c: Json) => c.name)])).toEqual([["Bills", ["Rent", "Phone"]], ["Everyday", ["Groceries"]]]);
  const undone = await api("sam@allot.test", "POST", `/plans/${planId}/activity/${added.body.activityId}/undo`, {});
  expect(undone.status).toBe(200);
  expect(await groups()).toEqual([]);
});
