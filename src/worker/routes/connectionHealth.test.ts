import { env } from "cloudflare:workers";
import { and, eq, isNull } from "drizzle-orm";
import { parseResponse } from "hono/client";
import { ulid } from "ulid";
import { assert, beforeEach, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { DEV_SEED, seedDevData } from "../devSeed";
import { setFakeToday } from "../providers/fake/state";
import { db, planApi } from "../test/api";

let planId: string;

beforeEach(async () => {
  await seedDevData(db);
  planId = ulid();
  await db
    .insert(s.plans)
    .values({ id: planId, householdId: DEV_SEED.household.id, name: "Test plan", personName: "Sam" });
  await setFakeToday(env.DB, "2026-11-02");
});

const { connections } = planApi;
const bankLink = connections[":connectionId"];

/** Links the Fake RBC, its chequing feeding a new account from Nov 2. */
async function link() {
  const linked = await parseResponse(
    connections.$post({ param: { planId }, json: { provider: "fake", publicToken: "fake-public-rbc" } }),
  );
  const accountId = await makeAccount();
  const bank = linked.accounts[0]!;
  expect(
    (
      await connections.accounts[":connectionAccountId"].feeds.$put({
        param: { planId, connectionAccountId: bank.connectionAccountId },
        json: { accountId, activeFrom: "2026-11-02" },
      })
    ).status,
  ).toBe(200);
  return { connectionId: linked.connectionId, connectionAccountId: bank.connectionAccountId, accountId };
}

async function makeAccount() {
  const id = ulid();
  await db.insert(s.accounts).values({ id, planId, name: "Chequing", kind: "chequing", onBudget: true });
  return id;
}

const connection = async (id: string) => (await db.query.connections.findFirst({ where: eq(s.connections.id, id) }))!;
const activeFeed = async (connectionAccountId: string) =>
  db.query.accountSources.findFirst({
    where: and(eq(s.accountSources.connectionAccountId, connectionAccountId), isNull(s.accountSources.activeTo)),
  });

describe("stopping, resuming and removing a link", () => {
  it("pauses without losing the feeds, then resumes from the saved cursor", async () => {
    const { connectionId, connectionAccountId } = await link();
    await parseResponse(bankLink.sync.$post({ param: { planId, connectionId } }));
    const cursor = (await connection(connectionId)).cursor;

    expect((await bankLink.pause.$post({ param: { planId, connectionId } })).status).toBe(200);
    expect((await connection(connectionId)).status).toBe("paused");
    expect(await activeFeed(connectionAccountId)).toBeDefined();
    // Paused links don't sync.
    expect((await bankLink.sync.$post({ param: { planId, connectionId } })).status).toBe(409);
    expect((await connection(connectionId)).cursor).toBe(cursor);

    await setFakeToday(env.DB, "2026-11-09");
    const resumed = await parseResponse(bankLink.resume.$post({ param: { planId, connectionId } }));
    assert(!resumed.background);
    expect(resumed.status).toBe("ok");
    expect(resumed.totals.inserted).toBeGreaterThan(0);
    expect((await bankLink.resume.$post({ param: { planId, connectionId } })).status).toBe(409);
  });

  it("removes a link: login deleted, accounts unlinked, transactions kept, still counted", async () => {
    const { connectionId, connectionAccountId, accountId } = await link();
    await parseResponse(bankLink.sync.$post({ param: { planId, connectionId } }));
    const before = await db.query.transactions.findMany({ where: eq(s.transactions.accountId, accountId) });
    expect(before.length).toBeGreaterThan(0);

    expect((await bankLink.$delete({ param: { planId, connectionId } })).status).toBe(200);
    expect(await connection(connectionId)).toMatchObject({ status: "removed", accessTokenEnc: null });
    expect((await connection(connectionId)).removedAt).not.toBeNull();
    expect(await activeFeed(connectionAccountId)).toBeUndefined();
    expect(await db.query.transactions.findMany({ where: eq(s.transactions.accountId, accountId) })).toHaveLength(
      before.length,
    );

    const list = await parseResponse(connections.$get({ param: { planId } }));
    expect(list.connections).toEqual([]);
    expect((await bankLink.sync.$post({ param: { planId, connectionId } })).status).toBe(409);
    // Removing again changes nothing.
    expect((await bankLink.$delete({ param: { planId, connectionId } })).status).toBe(200);
  });

  it("counts the household's Plaid links in every status against the cap", async () => {
    for (const status of ["ok", "removed", "revoked"] as const) {
      await db.insert(s.connections).values({
        id: ulid(),
        planId,
        provider: "plaid",
        providerItemId: ulid(),
        institutionName: "Bank",
        status,
        createdAt: 0,
        updatedAt: 0,
      });
    }
    await db.insert(s.connections).values({
      id: ulid(),
      planId,
      provider: "fake",
      providerItemId: ulid(),
      institutionName: "Fake",
      createdAt: 0,
      updatedAt: 0,
    });
    const list = await parseResponse(connections.$get({ param: { planId } }));
    expect(list.plaidLinks).toEqual({ used: 3, limit: 10 });
  });
});
