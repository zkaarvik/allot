import { env } from "cloudflare:workers";
import { and, eq, isNull } from "drizzle-orm";
import { parseResponse } from "hono/client";
import { ulid } from "ulid";
import { assert, beforeEach, describe, expect, it } from "vitest";
import { addDays } from "../../domain/dates";
import { cents } from "../../domain/money";
import { DEFAULT_TIME_ZONE, monthOf, todayIn } from "../../domain/months";
import * as s from "../../db/schema";
import { DEV_SEED, seedDevData } from "../devSeed";
import { DEV_USER_COOKIE } from "../middleware";
import { balancesOn, fakeAccounts } from "../providers/fake/generate";
import { setFakeToday } from "../providers/fake/state";
import { createAccount } from "../services/accounts";
import { rebuildStatements } from "../services/totals";
import { api, app, db, planApi, sam } from "../test/api";

let planId: string;

const { connections } = planApi;
const bankLink = connections[":connectionId"];

beforeEach(async () => {
  await seedDevData(db);
  planId = ulid();
  await db
    .insert(s.plans)
    .values({ id: planId, householdId: DEV_SEED.household.id, name: "Test plan", personName: "Sam" });
});

const START = "2026-11-02";

/**
 * Links the Fake RBC, makes an Allot account for each of its accounts starting at the bank's
 * balance the day before `START`, and has each fed from `START`. The clock is at `START`.
 */
async function linkRbc() {
  await setFakeToday(env.DB, START);
  expect((await connections["link-session"].$post({ param: { planId }, json: { provider: "fake" } })).status).toBe(200);
  const linked = await connections.$post({
    param: { planId },
    json: { provider: "fake", publicToken: "fake-public-rbc" },
  });
  expect(linked.status).toBe(201);
  const { connectionId, accounts } = await parseResponse(linked);
  const connection = (await db.query.connections.findFirst({ where: eq(s.connections.id, connectionId) }))!;
  expect(connection.accessTokenEnc).not.toContain("fake-access");

  const seed = connection.providerItemId;
  const bankAccounts = fakeAccounts(seed, "rbc", false);
  const opening = balancesOn(seed, bankAccounts, addDays(START, -1), 0);
  const ctx = {
    db,
    user: (await db.query.users.findFirst({ where: eq(s.users.id, sam.id) }))!,
    planId,
    now: Date.UTC(2026, 10, 1, 20),
  };
  const feeds: { accountId: string; providerAccountId: string; connectionAccountId: string }[] = [];
  for (const bank of accounts) {
    const balance = opening.find((b) => b.providerAccountId === bank.providerAccountId)!.current!;
    const kind = bank.name.includes("Savings") ? "savings" : "chequing";
    const account = (
      await createAccount(ctx, { name: bank.name, kind, startingBalance: cents(balance), date: addDays(START, -1) })
    ).value;
    expect(
      (
        await connections.accounts[":connectionAccountId"].feeds.$put({
          param: { planId, connectionAccountId: bank.connectionAccountId },
          json: { accountId: account.id, activeFrom: START },
        })
      ).status,
    ).toBe(200);
    feeds.push({
      accountId: account.id,
      providerAccountId: bank.providerAccountId,
      connectionAccountId: bank.connectionAccountId,
    });
  }
  return { connectionId, seed, bankAccounts, feeds };
}

/** Allot's view of an account from the bank's rows: posted and pending sums, and the bank IDs. */
async function bankRows(accountId: string) {
  const rows = await db.query.transactions.findMany({
    where: and(eq(s.transactions.accountId, accountId), isNull(s.transactions.deletedAt)),
  });
  const bank = rows.filter((r) => r.connectionAccountId !== null);
  return {
    posted: rows.filter((r) => r.status === "posted").reduce((sum, r) => sum + r.amount, 0),
    pending: bank.filter((r) => r.status === "pending").reduce((sum, r) => sum + r.amount, 0),
    ids: bank.map((r) => r.externalId),
    toApprove: rows.filter((r) => r.needsReview).length,
  };
}

describe("a month of Fake bank activity", () => {
  it("syncs day by day into each account, matching the bank's balances and keeping the totals right", async () => {
    const { connectionId, seed, bankAccounts, feeds } = await linkRbc();
    const end = addDays(START, 30);

    // The first sync goes back 90 days; nothing before the start is taken.
    const first = await parseResponse(bankLink.sync.$post({ param: { planId, connectionId } }));
    expect(first).toMatchObject({ status: "ok", error: null });
    assert(!first.background);
    expect(first.totals.skipped).toBeGreaterThan(50);

    for (let day = START; day < end;) {
      day = addDays(day, 1);
      const moved = await parseResponse(api.dev.fake.clock.$post({ json: { date: day, sync: true } }));
      expect(moved.synced).toMatchObject([{ status: "ok" }]);
    }

    const balances = balancesOn(seed, bankAccounts, end, 0);
    const opening = balancesOn(seed, bankAccounts, addDays(START, -1), 0);
    for (const feed of feeds) {
      const bank = balances.find((b) => b.providerAccountId === feed.providerAccountId)!;
      const before = opening.find((b) => b.providerAccountId === feed.providerAccountId)!;
      const allot = await bankRows(feed.accountId);
      // Posted transactions add up to the bank's balance; pending ones to what's on hold.
      expect(allot.posted).toBe(bank.current);
      if (bank.available !== null) expect(allot.pending).toBe(bank.available - bank.current!);
      expect(new Set(allot.ids).size).toBe(allot.ids.length);
      expect(before.current).not.toBe(bank.current);
    }
    const chequing = await bankRows(feeds[0]!.accountId);
    expect(chequing.toApprove).toBeGreaterThan(20);
    // Syncing stores the totals up to this month by the real clock, whatever day the Fake bank is on.
    const thisMonth = monthOf(todayIn(DEFAULT_TIME_ZONE, Date.now()));
    expect(await rebuildStatements(db, planId, thisMonth)).toHaveLength(0);

    // The bank's balances are stored on its accounts after each sync.
    const listed = await parseResponse(connections.$get({ param: { planId } }));
    const listedChequing = listed.connections[0]!.accounts.find((a) => a.accountId === feeds[0]!.accountId)!;
    expect(listedChequing.balanceCurrent).toBe(balances[0]!.current);
  });

  it("catches up on three weeks in one sync, matching the bank's balances", async () => {
    const { connectionId, seed, bankAccounts, feeds } = await linkRbc();
    const end = addDays(START, 21);
    await setFakeToday(env.DB, end);
    await parseResponse(bankLink.sync.$post({ param: { planId, connectionId } }));

    const balances = balancesOn(seed, bankAccounts, end, 0);
    for (const feed of feeds) {
      const bank = balances.find((b) => b.providerAccountId === feed.providerAccountId)!;
      expect((await bankRows(feed.accountId)).posted).toBe(bank.current);
    }
  });

  it("sets the connection's status when the login breaks, and syncs again once it's fixed", async () => {
    const { connectionId } = await linkRbc();
    expect((await api.dev.fake.switches.$post({ json: { connectionId, name: "login_broken", on: true } })).status).toBe(
      200,
    );
    const broken = await parseResponse(bankLink.sync.$post({ param: { planId, connectionId } }));
    expect(broken).toMatchObject({ status: "login_required", error: { kind: "login_required" } });
    expect((await db.query.connections.findFirst({ where: eq(s.connections.id, connectionId) }))?.status).toBe(
      "login_required",
    );

    await parseResponse(api.dev.fake.switches.$post({ json: { connectionId, name: "login_broken", on: false } }));
    expect(await parseResponse(bankLink.sync.$post({ param: { planId, connectionId } }))).toMatchObject({
      status: "ok",
    });
  });

  it("refuses a provider that isn't available, and the Fake bank outside development", async () => {
    expect(
      await (await connections.$post({ param: { planId }, json: { provider: "plaid", publicToken: "x" } })).json(),
    ).toMatchObject({ error: { code: "provider_unavailable" } });
    const res = await app.request(
      `/api/plans/${planId}/connections`,
      {
        method: "POST",
        headers: { Cookie: `${DEV_USER_COOKIE}=${sam.id}`, "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "fake", publicToken: "fake-public-rbc" }),
      },
      { ...env, ENVIRONMENT: "production" },
    );
    expect(res.status).not.toBe(201);
  });
});
