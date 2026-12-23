import { env } from "cloudflare:workers";
import { and, eq, isNull } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import { addDays } from "../../domain/dates";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { DEV_SEED, seedDevData } from "../devSeed";
import { DEV_USER_COOKIE } from "../middleware";
import { balancesOn, fakeAccounts } from "../providers/fake/generate";
import { setFakeToday } from "../providers/fake/state";
import { createAccount } from "../services/accounts";
import { rebuildStatements } from "../services/totals";
import { apiCall, type Json, app, db, sam } from "../test/api";

let planId: string;

const api = (method: string, path: string, body?: unknown) => apiCall(method, `/api/plans/${planId}/connections${path}`, body);

beforeEach(async () => {
  await seedDevData(db);
  planId = ulid();
  await db.insert(s.plans).values({ id: planId, householdId: DEV_SEED.household.id, name: "Test plan", personName: "Sam" });
});

const START = "2026-11-02";

/**
 * Links the Fake RBC, makes an Allot account for each of its accounts starting at the bank's
 * balance the day before `START`, and has each fed from `START`. The clock is at `START`.
 */
async function linkRbc() {
  await setFakeToday(env.DB, START);
  expect((await api("POST", "/link-session", { provider: "fake" })).status).toBe(200);
  const linked = await api("POST", "", { provider: "fake", publicToken: "fake-public-rbc" });
  expect(linked.status).toBe(201);
  const connectionId = linked.body.connectionId as string;
  const connection = (await db.query.connections.findFirst({ where: eq(s.connections.id, connectionId) }))!;
  expect(connection.accessTokenEnc).not.toContain("fake-access");

  const seed = connection.providerItemId;
  const bankAccounts = fakeAccounts(seed, "rbc", false);
  const opening = balancesOn(seed, bankAccounts, addDays(START, -1), 0);
  const ctx = { db, user: (await db.query.users.findFirst({ where: eq(s.users.id, sam.id) }))!, planId, now: Date.UTC(2026, 10, 1, 20) };
  const feeds: { accountId: string; providerAccountId: string; connectionAccountId: string }[] = [];
  for (const bank of linked.body.accounts as { connectionAccountId: string; providerAccountId: string; name: string }[]) {
    const balance = opening.find((b) => b.providerAccountId === bank.providerAccountId)!.current!;
    const kind = bank.name.includes("Savings") ? "savings" : "chequing";
    const account = (await createAccount(ctx, { name: bank.name, kind, startingBalance: cents(balance), date: addDays(START, -1) })).value;
    expect((await api("PUT", `/accounts/${bank.connectionAccountId}/feeds`, { accountId: account.id, activeFrom: START })).status).toBe(200);
    feeds.push({ accountId: account.id, providerAccountId: bank.providerAccountId, connectionAccountId: bank.connectionAccountId });
  }
  return { connectionId, seed, bankAccounts, feeds };
}

/** Allot's view of an account from the bank's rows: posted and pending sums, and the bank IDs. */
async function bankRows(accountId: string) {
  const rows = await db.query.transactions.findMany({ where: and(eq(s.transactions.accountId, accountId), isNull(s.transactions.deletedAt)) });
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
    const first = await api("POST", `/${connectionId}/sync`);
    expect(first.body).toMatchObject({ status: "ok", error: null });
    expect(first.body.totals.skipped).toBeGreaterThan(50);

    for (let day = START; day < end; ) {
      day = addDays(day, 1);
      const moved = await apiCall("POST", "/api/dev/fake/clock", { date: day, sync: true });
      expect(moved.body.synced).toMatchObject([{ status: "ok" }]);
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
    expect(await rebuildStatements(db, planId, "2026-12")).toHaveLength(0);

    // The bank's balances are stored on its accounts after each sync.
    const listed = await api("GET", "");
    const listedChequing = listed.body.connections[0].accounts.find((a: Json) => a.accountId === feeds[0]!.accountId);
    expect(listedChequing.balanceCurrent).toBe(balances[0]!.current);
  });

  it("catches up on three weeks in one sync, matching the bank's balances", async () => {
    const { connectionId, seed, bankAccounts, feeds } = await linkRbc();
    const end = addDays(START, 21);
    await setFakeToday(env.DB, end);
    await api("POST", `/${connectionId}/sync`);

    const balances = balancesOn(seed, bankAccounts, end, 0);
    for (const feed of feeds) {
      const bank = balances.find((b) => b.providerAccountId === feed.providerAccountId)!;
      expect((await bankRows(feed.accountId)).posted).toBe(bank.current);
    }
  });

  it("sets the connection's status when the login breaks, and syncs again once it's fixed", async () => {
    const { connectionId } = await linkRbc();
    expect((await apiCall("POST", "/api/dev/fake/switches", { connectionId, name: "login_broken", on: true })).status).toBe(200);
    const broken = await api("POST", `/${connectionId}/sync`);
    expect(broken.body).toMatchObject({ status: "login_required", error: { kind: "login_required" } });
    expect((await db.query.connections.findFirst({ where: eq(s.connections.id, connectionId) }))?.status).toBe("login_required");

    await apiCall("POST", "/api/dev/fake/switches", { connectionId, name: "login_broken", on: false });
    expect((await api("POST", `/${connectionId}/sync`)).body).toMatchObject({ status: "ok" });
  });

  it("refuses a provider that isn't available, and the Fake bank outside development", async () => {
    expect((await api("POST", "", { provider: "plaid", publicToken: "x" })).body.error.code).toBe("provider_unavailable");
    const res = await app.request(
      `/api/plans/${planId}/connections`,
      { method: "POST", headers: { Cookie: `${DEV_USER_COOKIE}=${sam.id}`, "Content-Type": "application/json" }, body: JSON.stringify({ provider: "fake", publicToken: "fake-public-rbc" }) },
      { ...env, ENVIRONMENT: "production" },
    );
    expect(res.status).not.toBe(201);
  });
});
