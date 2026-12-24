import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { parseResponse } from "hono/client";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { DEV_SEED, seedDevData } from "../devSeed";
import { setFakeSwitch, setFakeToday } from "../providers/fake/state";
import { app, db, developmentEnv, planApi } from "../test/api";

let planId: string;

const { connections } = planApi;
const bankLink = connections[":connectionId"];

beforeEach(async () => {
  await seedDevData(db);
  planId = ulid();
  await db
    .insert(s.plans)
    .values({ id: planId, householdId: DEV_SEED.household.id, name: "Test plan", personName: "Sam" });
  await setFakeToday(env.DB, "2026-11-02");
});

async function link() {
  const linked = await connections.$post({
    param: { planId },
    json: { provider: "fake", publicToken: "fake-public-rbc" },
  });
  expect(linked.status).toBe(201);
  const { connectionId } = await parseResponse(linked);
  return (await db.query.connections.findFirst({ where: eq(s.connections.id, connectionId) }))!;
}

/** Posts a webhook with no sign-in, as a provider would. */
async function webhook(provider: string, body: unknown, environment: Env = developmentEnv) {
  const res = await app.request(
    `/api/webhooks/${provider}`,
    { method: "POST", body: JSON.stringify(body) },
    environment,
  );
  return { status: res.status, body: await res.json<Record<string, unknown>>() };
}

const connection = async (id: string) => (await db.query.connections.findFirst({ where: eq(s.connections.id, id) }))!;

describe("webhooks", () => {
  it("syncs on SYNC_UPDATES_AVAILABLE, once per body", async () => {
    const c = await link();
    expect(c.lastSyncedAt).toBeNull();
    const body = { webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: c.providerItemId, n: 1 };
    expect(await webhook("fake", body)).toEqual({ status: 200, body: { received: true } });
    const synced = await connection(c.id);
    expect(synced.lastSyncedAt).not.toBeNull();
    expect(synced.cursor).not.toBeNull();

    // The same body again is dropped: recorded once.
    expect((await webhook("fake", body)).status).toBe(200);
    const events = await db.query.webhookEvents.findMany({
      where: eq(s.webhookEvents.providerItemId, c.providerItemId),
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.processedAt).not.toBeNull();
  });

  it("sets the status for a login problem and marks new accounts", async () => {
    const c = await link();
    await webhook("fake", { webhook_code: "ITEM_LOGIN_REQUIRED", item_id: c.providerItemId });
    expect(await connection(c.id)).toMatchObject({ status: "login_required", statusDetail: "ITEM_LOGIN_REQUIRED" });

    await webhook("fake", { webhook_code: "NEW_ACCOUNTS_AVAILABLE", item_id: c.providerItemId });
    expect((await connection(c.id)).newAccountsAt).not.toBeNull();
  });

  it("ignores webhooks for a paused connection", async () => {
    const c = await link();
    await db.update(s.connections).set({ status: "paused" }).where(eq(s.connections.id, c.id));
    await webhook("fake", { webhook_code: "ITEM_LOGIN_REQUIRED", item_id: c.providerItemId });
    expect((await connection(c.id)).status).toBe("paused");
  });

  it("refuses what it can't verify, and providers that aren't set up", async () => {
    expect((await webhook("fake", { hello: "there" })).status).toBe(401);
    expect(
      (
        await webhook(
          "fake",
          { webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "fake-x" },
          { ...env, ENVIRONMENT: "production" },
        )
      ).status,
    ).toBe(404);
    // Plaid without its secrets.
    expect((await webhook("plaid", { webhook_code: "SYNC_UPDATES_AVAILABLE" })).status).toBe(404);
    expect((await webhook("nobody", {})).status).toBe(404);
  });
});

describe("update mode", () => {
  it("signs in again to the same link: back to ok, new accounts cleared, synced", async () => {
    const c = await link();
    await setFakeSwitch(env.DB, c.providerItemId, "login_broken", true);
    expect(await parseResponse(bankLink.sync.$post({ param: { planId, connectionId: c.id } }))).toMatchObject({
      status: "login_required",
    });
    await webhook("fake", { webhook_code: "NEW_ACCOUNTS_AVAILABLE", item_id: c.providerItemId });

    const session = await bankLink["link-session"].$post({
      param: { planId, connectionId: c.id },
      json: { newAccounts: true },
    });
    expect(session.status).toBe(200);
    expect((await parseResponse(session)).provider).toBe("fake");
    const finished = await bankLink.relinked.$post({ param: { planId, connectionId: c.id } });
    expect(finished.status).toBe(200);
    expect((await parseResponse(finished)).sync).toMatchObject({ status: "ok", error: null });
    expect(await connection(c.id)).toMatchObject({ status: "ok", statusDetail: null, newAccountsAt: null });
    // Still one link.
    expect(await db.query.connections.findMany({ where: eq(s.connections.planId, planId) })).toHaveLength(1);
  });

  it("keeps a paused link paused, and refuses a revoked one", async () => {
    const c = await link();
    await db.update(s.connections).set({ status: "paused" }).where(eq(s.connections.id, c.id));
    expect((await parseResponse(bankLink.relinked.$post({ param: { planId, connectionId: c.id } }))).sync).toBeNull();
    expect((await connection(c.id)).status).toBe("paused");

    await db.update(s.connections).set({ status: "revoked" }).where(eq(s.connections.id, c.id));
    expect((await bankLink["link-session"].$post({ param: { planId, connectionId: c.id }, json: {} })).status).toBe(
      409,
    );
  });
});
