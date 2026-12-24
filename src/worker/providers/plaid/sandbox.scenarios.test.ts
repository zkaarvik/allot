/**
 * Plaid Sandbox scenarios (technical design §9.4; M4 is done when every one passes, errors included).
 * They run against Plaid's real Sandbox with `npm run plaid:sandbox`, which hands the test Worker the
 * Sandbox keys from .dev.vars; every other run skips them. Everything on Allot's side runs on the test
 * run's own local D1, so no real plan is touched. Each run makes a few Sandbox Items and removes them.
 *
 * Not covered here, because they need Plaid to reach Allot from the internet: a webhook Plaid really
 * signed (verification is tested with locally signed tokens in plaid.test.ts), and NEW_ACCOUNTS_AVAILABLE
 * and the other webhooks Plaid fires (handled as the Fake bank's in webhooks.test.ts). Plaid Link's own
 * window is tried by hand.
 */
import { env } from "cloudflare:workers";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { hc, parseResponse } from "hono/client";
import { ulid } from "ulid";
import { afterAll, assert, beforeAll, describe, expect, it } from "vitest";
import * as s from "../../../db/schema";
import { cents } from "../../../domain/money";
import { monthOf, DEFAULT_TIME_ZONE, todayIn } from "../../../domain/months";
import { decryptToken, encryptToken } from "../../crypto";
import { DEV_SEED, seedDevData } from "../../devSeed";
import { createAccount } from "../../services/accounts";
import { rebuildStatements } from "../../services/totals";
import { type PlaidClient, PlaidApiError, createPlaidClient, plaidSettings, syncSchema } from "./client";
import type { AppType } from "../../app";
import { DEV_USER_COOKIE } from "../../middleware";
import { app, db, developmentEnv, sam } from "../../test/api";

const running = (env as unknown as Record<string, string | undefined>)["PLAID_SANDBOX_RUN"] === "1";

let planId: string;
/** First Platypus Bank: its connection, its fed accounts (bank account ID → Allot account ID). */
let platypus: { connectionId: string; token: string; fed: Map<string, string> };
let client: PlaidClient;
/** Every Sandbox access token this run made, so afterAll can remove what the scenarios didn't. */
const madeTokens = new Set<string>();

/** Allot's address in these requests: the local dev server's, which Plaid's Dashboard allows as the OAuth redirect. */
const ORIGIN = "http://localhost:5173";

const { api } = hc<AppType>(ORIGIN, {
  headers: { Cookie: `${DEV_USER_COOKIE}=${sam.id}` },
  fetch: (input: RequestInfo | URL, init?: RequestInit) => app.request(input, init, developmentEnv),
});
const { connections } = api.plans[":planId"];
const bankLink = connections[":connectionId"];

/** Asks the dev route to link a Sandbox bank, as Plaid Link would. */
const sandboxLink = (institutionId: string, options: { user?: "user_good"; password?: string } = {}) =>
  api.dev.plaid.link.$post({ json: { planId, institutionId, ...options } });

/** Links a Sandbox bank that takes its login. */
async function linkBank(institutionId: string) {
  const linked = await parseResponse(sandboxLink(institutionId));
  madeTokens.add(await accessToken(linked.connectionId));
  return linked;
}

async function accessToken(connectionId: string): Promise<string> {
  const row = (await db.query.connections.findFirst({ where: eq(s.connections.id, connectionId) }))!;
  return decryptToken(developmentEnv, row.id, row.accessTokenEnc!);
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const connection = async (id: string) => (await db.query.connections.findFirst({ where: eq(s.connections.id, id) }))!;

/** Everything Plaid has for an Item now, from a fresh cursor: transaction ID → account ID. */
async function everythingAtPlaid(token: string): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  let cursor: string | undefined;
  for (let pages = 0; pages < 50; pages++) {
    const page = await client.call(
      "/transactions/sync",
      { access_token: token, count: 500, ...(cursor ? { cursor } : {}) },
      syncSchema,
    );
    for (const t of [...page.added, ...page.modified]) ids.set(t.transaction_id, t.account_id);
    for (const r of page.removed) ids.delete(r.transaction_id);
    cursor = page.next_cursor;
    if (!page.has_more) break;
  }
  return ids;
}

/** The bank IDs of the rows a fed account holds from its bank. */
async function bankIdsIn(accountId: string): Promise<Set<string>> {
  const rows = await db.query.transactions.findMany({
    columns: { externalId: true },
    where: and(
      eq(s.transactions.accountId, accountId),
      isNotNull(s.transactions.connectionAccountId),
      isNull(s.transactions.deletedAt),
    ),
  });
  return new Set(rows.map((r) => r.externalId!));
}

/** Each fed account holds exactly the bank's transactions Plaid has for it, each once, and the totals add up. */
async function expectMatchesPlaid() {
  const atPlaid = await everythingAtPlaid(platypus.token);
  for (const [bankAccountId, accountId] of platypus.fed) {
    const expected = new Set([...atPlaid].filter(([, a]) => a === bankAccountId).map(([id]) => id));
    const rows = await db.query.transactions.findMany({
      columns: { externalId: true },
      where: and(
        eq(s.transactions.accountId, accountId),
        isNotNull(s.transactions.connectionAccountId),
        isNull(s.transactions.deletedAt),
      ),
    });
    expect(new Set(rows.map((r) => r.externalId!)), bankAccountId).toEqual(expected);
    expect(rows, `${bankAccountId}: a bank transaction stored twice`).toHaveLength(expected.size);
  }
  expect(await rebuildStatements(db, planId, monthOf(todayIn(DEFAULT_TIME_ZONE, Date.now())))).toEqual([]);
}

const sameIds = (a: Map<string, string>, b: Map<string, string>) =>
  a.size === b.size && [...a.keys()].every((id) => b.has(id));

describe.skipIf(!running)("Plaid Sandbox scenarios", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    client = createPlaidClient(plaidSettings(developmentEnv)!, { log: () => {} });
    await seedDevData(db);
    planId = ulid();
    await db
      .insert(s.plans)
      .values({ id: planId, householdId: DEV_SEED.household.id, name: "Sandbox scenarios", personName: "Sam" });
  });

  afterAll(async () => {
    // Remove whatever a failed scenario left at Plaid, so Sandbox Items don't pile up.
    for (const token of madeTokens) {
      await client.call("/item/remove", { access_token: token }, syncSchema.pick({})).catch(() => {});
    }
  });

  it("links a bank without OAuth and lists its accounts, card and loan balances as owed", async () => {
    const linked = await linkBank("ins_109508");
    expect(linked.institutionName).toBe("First Platypus Bank");
    const accounts = linked.accounts;
    const checking = accounts.find((a) => a.subtype === "checking")!;
    const card = accounts.find((a) => a.type === "credit")!;
    expect(checking.balanceCurrent).toBeGreaterThan(0);
    expect(card.balanceCurrent).toBeLessThan(0);
    for (const loan of accounts.filter((a) => a.type === "loan")) expect(loan.balanceCurrent).toBeLessThanOrEqual(0);

    // Checking and the card feed new accounts from long ago, so everything Plaid has counts.
    const user = (await db.query.users.findFirst({ where: eq(s.users.id, sam.id) }))!;
    const fed = new Map<string, string>();
    for (const bank of [checking, card]) {
      const kind = bank === card ? "credit_card" : "chequing";
      const account = (
        await createAccount(
          { db, user, planId, now: Date.now() },
          { name: bank.name, kind, startingBalance: cents(0), date: "2020-01-01" },
        )
      ).value;
      expect(
        (
          await connections.accounts[":connectionAccountId"].feeds.$put({
            param: { planId, connectionAccountId: bank.connectionAccountId },
            json: { accountId: account.id, activeFrom: "2020-01-02" },
          })
        ).status,
      ).toBe(200);
      fed.set(bank.providerAccountId, account.id);
    }
    const connectionId = linked.connectionId;
    platypus = { connectionId, token: await accessToken(connectionId), fed };
  });

  it("links an OAuth bank", async () => {
    const linked = await linkBank("ins_127287");
    expect(linked.institutionName).toBe("Platypus OAuth Bank");
    expect(linked.accounts.length).toBeGreaterThan(0);
  });

  it("the first sync brings in everything Plaid has for the fed accounts, and the totals add up", async () => {
    // A new Item can take a few seconds before Plaid has its transactions.
    let inserted = 0;
    for (let tries = 0; tries < 10 && inserted === 0; tries++) {
      if (tries > 0) await wait(3000);
      const sync = await parseResponse(bankLink.sync.$post({ param: { planId, connectionId: platypus.connectionId } }));
      assert(!sync.background);
      expect(sync).toMatchObject({ status: "ok", error: null });
      inserted += sync.totals.inserted;
    }
    expect(inserted).toBeGreaterThan(0);

    await expectMatchesPlaid();

    // Balances are stored for every bank account, the card's as owed.
    const bankAccounts = await db.query.connectionAccounts.findMany({
      where: eq(s.connectionAccounts.connectionId, platypus.connectionId),
    });
    expect(bankAccounts.every((a) => a.balanceAt !== null)).toBe(true);
    expect(bankAccounts.find((a) => a.type === "credit")!.balanceCurrent).toBeLessThan(0);
  });

  it("syncing again leaves Allot matching Plaid, with nothing twice", async () => {
    // Plaid's dynamic Sandbox user can add transactions between two syncs, so the count of new rows
    // isn't fixed; what matters is that Allot still matches Plaid and no bank transaction is stored twice.
    const sync = await parseResponse(bankLink.sync.$post({ param: { planId, connectionId: platypus.connectionId } }));
    expect(sync).toMatchObject({ status: "ok", error: null });
    assert(!sync.background);
    expect(sync.totals.duplicates).toBe(0);
    await expectMatchesPlaid();
  });

  it(
    "after a refresh, new and posted transactions arrive and Allot still matches Plaid",
    { timeout: 180_000 },
    async (ctx) => {
      // user_transactions_dynamic: a refresh adds transactions and posts pending ones, though not
      // every time. Wait for Plaid to have them first; if it has nothing new, there's nothing to check.
      const before = await everythingAtPlaid(platypus.token);
      await client.call("/transactions/refresh", { access_token: platypus.token }, syncSchema.pick({}));
      let atPlaid = before;
      for (let tries = 0; tries < 30 && sameIds(atPlaid, before); tries++) {
        await wait(4000);
        atPlaid = await everythingAtPlaid(platypus.token);
      }
      if (sameIds(atPlaid, before)) {
        console.warn("Skipped: Plaid's Sandbox had nothing new two minutes after the refresh. Run it again.");
        ctx.skip();
      }

      const sync = await parseResponse(bankLink.sync.$post({ param: { planId, connectionId: platypus.connectionId } }));
      assert(!sync.background);
      expect(sync.error).toBeNull();
      await expectMatchesPlaid();
    },
  );

  it("a lapsed login stops the sync with login_required, and update mode gives a sign-in session", async () => {
    expect(
      (await api.dev.plaid.break.$post({ json: { connectionId: platypus.connectionId, what: "reset_login" } })).status,
    ).toBe(200);
    const sync = await parseResponse(bankLink.sync.$post({ param: { planId, connectionId: platypus.connectionId } }));
    expect(sync).toMatchObject({ status: "login_required", error: { kind: "login_required" } });
    expect((await connection(platypus.connectionId)).statusDetail).toMatch(/^ITEM_LOGIN_REQUIRED \(/);

    const session = await bankLink["link-session"].$post({
      param: { planId, connectionId: platypus.connectionId },
      json: { newAccounts: false },
    });
    expect(session.status).toBe(200);
    expect((await parseResponse(session)).token).toMatch(/^link-sandbox-/);
    // Without signing in through Plaid Link, finishing update mode still finds the login lapsed.
    expect((await bankLink.relinked.$post({ param: { planId, connectionId: platypus.connectionId } })).status).toBe(
      502,
    );
  });

  it("a login Plaid doesn't know marks the link revoked", async () => {
    const id = ulid();
    await db.insert(s.connections).values({
      id,
      planId,
      provider: "plaid",
      providerItemId: `unknown-${id}`,
      institutionName: "Unknown bank",
      accessTokenEnc: await encryptToken(developmentEnv, id, "access-sandbox-00000000-0000-0000-0000-000000000000"),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const sync = await parseResponse(bankLink.sync.$post({ param: { planId, connectionId: id } }));
    expect(sync).toMatchObject({ status: "revoked", error: { kind: "revoked" } });
  });

  it("linking errors come back in Allot's terms", async () => {
    // Sandbox's error passwords work with user_good.
    const down = await sandboxLink("ins_109508", { user: "user_good", password: "error_INSTITUTION_DOWN" });
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ error: { code: "provider_unavailable" } });

    const locked = await sandboxLink("ins_109508", { user: "user_good", password: "error_ITEM_LOCKED" });
    expect(locked.status).toBe(502);
    expect(await locked.json()).toMatchObject({ error: { code: "provider_login_required" } });
  });

  it("removing a link removes it at Plaid and keeps its transactions", async () => {
    const accountId = [...platypus.fed.values()][0]!;
    const before = (await bankIdsIn(accountId)).size;
    expect((await bankLink.$delete({ param: { planId, connectionId: platypus.connectionId } })).status).toBe(200);
    expect(await connection(platypus.connectionId)).toMatchObject({ status: "removed", accessTokenEnc: null });
    expect((await bankIdsIn(accountId)).size).toBe(before);

    // Plaid no longer knows the login.
    const err = await client
      .call("/item/get", { access_token: platypus.token }, syncSchema.pick({}))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlaidApiError);
    expect((err as PlaidApiError).body.error_code).toMatch(/ITEM_NOT_FOUND|INVALID_ACCESS_TOKEN/);
    madeTokens.delete(platypus.token);
  });
});
