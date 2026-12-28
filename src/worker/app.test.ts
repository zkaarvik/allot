import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import { createApp } from "./app";
import { DEV_SEED, seedDevData } from "./devSeed";
import { makeAccess, TEST_ACCESS } from "./test/accessKeys";

const db = drizzle(env.DB, { schema });

/** The environment of a production deployment with Cloudflare Access configured. */
const productionEnv = {
  ...env,
  ENVIRONMENT: "production",
  ACCESS_TEAM_DOMAIN: TEST_ACCESS.teamDomain,
  ACCESS_AUD: TEST_ACCESS.audience,
};
const developmentEnv = { ...env, ENVIRONMENT: "development" };

const sam = DEV_SEED.users[0];

beforeEach(async () => {
  await seedDevData(db);
  // A second household, to prove one household never sees another's plans.
  await db.batch([
    db
      .insert(schema.households)
      .values({ id: "01JOTHERHOUSEHOLD000000000", name: "Other household" })
      .onConflictDoNothing(),
    db
      .insert(schema.plans)
      .values({
        id: "01JOTHERPLAN0000000000000",
        householdId: "01JOTHERHOUSEHOLD000000000",
        name: "Other plan",
        personName: "Other",
      })
      .onConflictDoNothing(),
  ]);
});

describe("in production", async () => {
  const access = await makeAccess();
  const app = createApp({ accessKeys: access.keys });

  async function getMe(headers: Record<string, string> = {}, envOverride: object = productionEnv) {
    const res = await app.request("/api/me", { headers }, envOverride);
    return { status: res.status, body: await res.json<Record<string, unknown>>() };
  }

  it("returns the signed-in user and only their household's plans", async () => {
    const token = await access.token({ email: "SAM@allot.test" });
    const { status, body } = await getMe({ "Cf-Access-Jwt-Assertion": token });
    expect(status).toBe(200);
    expect(body).toMatchObject({ user: { id: sam.id, name: "Sam" }, defaultPlanId: sam.defaultPlanId });
    expect((body["plans"] as { id: string }[]).map((p) => p.id).sort()).toEqual(DEV_SEED.plans.map((p) => p.id).sort());
  });

  it("refuses a request with no Access token", async () => {
    const { status, body } = await getMe();
    expect(status).toBe(403);
    expect(body).toMatchObject({ error: { code: "access_denied" } });
  });

  it("refuses a token for another Access application, naming ACCESS_AUD", async () => {
    const token = await access.token({ email: sam.email }, { audience: "another-app" });
    const { status, body } = await getMe({ "Cf-Access-Jwt-Assertion": token });
    expect(status).toBe(403);
    expect(JSON.stringify(body)).toContain("ACCESS_AUD");
  });

  it("refuses a token from another Access team, naming ACCESS_TEAM_DOMAIN", async () => {
    const token = await access.token({ email: sam.email }, { issuer: "https://other.cloudflareaccess.com" });
    const { status, body } = await getMe({ "Cf-Access-Jwt-Assertion": token });
    expect(status).toBe(403);
    expect(JSON.stringify(body)).toContain("ACCESS_TEAM_DOMAIN");
  });

  it("accepts a team domain set with https:// and a trailing slash", async () => {
    const token = await access.token({ email: sam.email });
    const { status } = await getMe(
      { "Cf-Access-Jwt-Assertion": token },
      { ...productionEnv, ACCESS_TEAM_DOMAIN: ` https://${TEST_ACCESS.teamDomain}/ ` },
    );
    expect(status).toBe(200);
  });

  it("refuses an expired token", async () => {
    const token = await access.token({ email: sam.email }, { expiresIn: "-1m" });
    expect((await getMe({ "Cf-Access-Jwt-Assertion": token })).status).toBe(403);
  });

  it("refuses a valid token for an email that isn't a household member", async () => {
    const token = await access.token({ email: "stranger@example.com" });
    const { status, body } = await getMe({ "Cf-Access-Jwt-Assertion": token });
    expect(status).toBe(403);
    expect(body).toMatchObject({ error: { code: "unknown_user" } });
  });

  /** D1, counting the trips to it: each query sent alone, and each batch. */
  function counting() {
    const trips = { count: 0 };
    const statement = (of: D1PreparedStatement): D1PreparedStatement =>
      new Proxy(of, {
        get(target, key) {
          if (key === "bind") return (...values: unknown[]) => statement(target.bind(...values));
          const value = Reflect.get(target, key) as unknown;
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            trips.count++;
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      });
    const DB = new Proxy(env.DB, {
      get(target, key) {
        if (key === "prepare") return (query: string) => statement(target.prepare(query));
        return Reflect.get(target, key) as unknown;
      },
    });
    return { DB, trips };
  }

  it("reads who is asking and their plan in one trip to the database", async () => {
    const headers = { "Cf-Access-Jwt-Assertion": await access.token({ email: sam.email }) };
    const { DB, trips } = counting();
    const accounts = await app.request(
      `/api/plans/${sam.defaultPlanId}/accounts`,
      { headers },
      { ...productionEnv, DB },
    );
    expect(accounts.status).toBe(200);
    // The user with the plan, then the accounts.
    expect(trips.count).toBe(2);
  });

  it("refuses a plan in another household, one that doesn't exist, and anyone new to Allot", async () => {
    const other = "01JOTHERPLAN0000000000000";
    const ask = async (path: string, email: string) => {
      const headers = { "Cf-Access-Jwt-Assertion": await access.token({ email }) };
      const res = await app.request(`/api${path}`, { headers }, productionEnv);
      return [res.status, (await res.json<{ error: { code: string } }>()).error.code];
    };
    for (const under of ["/plans", "/sharing/plans"]) {
      expect(await ask(`${under}/${other}/accounts`, sam.email)).toEqual([404, "plan_not_found"]);
      expect(await ask(`${under}/nowhere/accounts`, sam.email)).toEqual([404, "plan_not_found"]);
      expect(await ask(`${under}/${other}/accounts`, "stranger@example.com")).toEqual([403, "unknown_user"]);
      expect(await ask(`${under}/${sam.defaultPlanId}/accounts`, "stranger@example.com")).toEqual([
        403,
        "unknown_user",
      ]);
    }
  });

  it("ignores the dev picker's cookie", async () => {
    const { status } = await getMe({ Cookie: `allot_dev_user=${sam.id}` });
    expect(status).toBe(403);
  });

  it("refuses every request when Access isn't configured", async () => {
    const token = await access.token({ email: sam.email });
    const { status, body } = await getMe(
      { "Cf-Access-Jwt-Assertion": token },
      { ...productionEnv, ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" },
    );
    expect(status).toBe(500);
    expect(body).toMatchObject({ error: { code: "access_not_configured" } });
  });

  /** Every route there is, as "GET /api/me", with something in place of its parameters. */
  const routes = [
    ...new Set(
      app.routes
        .filter((r) => r.method !== "ALL")
        .map((r) => `${r.method} ${r.path.replaceAll(/:\w+(\{[^}]*\})?/g, "x")}`),
    ),
  ];
  const isDev = (route: string) => route.includes(" /api/dev/");
  /** What answers without a sign-in: the way back from one, and the bank's webhooks, which have their own check. */
  const isOpen = (route: string) => route === "GET /api/sign-in" || route.includes(" /api/webhooks/");
  const send = (route: string, headers: Record<string, string> = {}) => {
    const [method, path] = route.split(" ") as [string, string];
    return app.request(path, { method, headers }, productionEnv);
  };

  it("refuses every route without a real Access token, whether it reads or changes", async () => {
    const needSignIn = routes.filter((route) => !isDev(route) && !isOpen(route));
    expect(needSignIn).toEqual(expect.arrayContaining(["GET /api/me", "POST /api/plans", "GET /api/sharing"]));
    const madeUp = { "Cf-Access-Jwt-Assertion": "not.a.token", Cookie: `allot_dev_user=${sam.id}` };
    for (const route of needSignIn)
      for (const headers of [{}, madeUp]) {
        const res = await send(route, headers);
        expect(res.status, route).toBe(403);
        expect(await res.json(), route).toMatchObject({ error: { code: "access_denied" } });
      }
  });

  it("hides the dev routes", async () => {
    const dev = routes.filter(isDev);
    expect(dev).toEqual(expect.arrayContaining(["GET /api/dev/users", "POST /api/dev/seed"]));
    for (const route of dev) expect((await send(route)).status, route).toBe(404);
  });
});

describe("in development", () => {
  const app = createApp();

  it("asks for a user to be chosen when none is", async () => {
    const res = await app.request("/api/me", {}, developmentEnv);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "dev_user_not_chosen" } });
  });

  it("signs in through the dev picker", async () => {
    const signIn = await app.request(
      "/api/dev/sign-in",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: sam.id }) },
      developmentEnv,
    );
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers.get("Set-Cookie")?.split(";")[0];
    expect(cookie).toBe(`allot_dev_user=${sam.id}`);

    const me = await app.request("/api/me", { headers: { Cookie: cookie ?? "" } }, developmentEnv);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ user: { id: sam.id } });
  });

  it("answers unknown API paths with the standard error shape", async () => {
    const res = await app.request("/api/nowhere", { headers: { Cookie: `allot_dev_user=${sam.id}` } }, developmentEnv);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
  });
});

describe("going back after signing in", () => {
  const app = createApp();
  const locationFor = async (to: string) => {
    const res = await app.request(`/api/sign-in?to=${encodeURIComponent(to)}`, {}, productionEnv);
    expect(res.status).toBe(302);
    return res.headers.get("Location");
  };

  it("returns to the screen the person was on", async () => {
    expect(await locationFor("/plans/p1/accounts?shared=to_share")).toBe("/plans/p1/accounts?shared=to_share");
  });

  it("never sends anyone to another site, or back to the API", async () => {
    for (const to of [
      "https://evil.test/",
      "//evil.test/",
      "/\\evil.test/",
      "/.//evil.test/",
      "javascript:alert(1)",
      "/api/sign-in",
    ]) {
      expect(await locationFor(to), to).toBe("/");
    }
  });
});
