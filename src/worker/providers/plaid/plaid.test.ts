import { env } from "cloudflare:workers";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { beforeEach, describe, expect, it } from "vitest";
import { ProviderError, type ProviderConnection } from "../types";
import { type PlaidSettings, createPlaidClient, plaidSettings } from "./client";
import { createPlaidProvider, readCursor, toBankTxn, toProviderAccount, toProviderBalance } from "./index";
import { clearWebhookKeyCache } from "./webhook";

const settings: PlaidSettings = { clientId: "client", secret: "secret", environment: "sandbox" };

type Handler = (body: Record<string, unknown>) => { status?: number; json: unknown };

/** A Plaid stand-in: a handler per path, and every call recorded. */
function fakePlaid(
  handlers: Record<string, Handler | Handler[]>,
  environment: PlaidSettings["environment"] = "sandbox",
) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(input as string).pathname;
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    calls.push({ path, body });
    const entry = handlers[path];
    const handler = Array.isArray(entry) ? entry.shift() : entry;
    if (!handler) throw new Error(`No handler for ${path}`);
    const { status = 200, json } = handler(body);
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const provider = createPlaidProvider({
    client: () =>
      createPlaidClient({ ...settings, environment }, { fetch: fetchImpl, sleep: async () => {}, log: () => {} }),
  });
  return { provider, calls };
}

const ctx = { env, db: null as never, now: Date.UTC(2026, 11, 17, 18), userId: "user-1", origin: "https://allot.test" };
const connection = (cursor: string | null = null): ProviderConnection => ({
  id: "c1",
  providerItemId: "item-1",
  accessToken: "access-1",
  cursor,
});

function txn(over: Record<string, unknown> = {}) {
  return {
    transaction_id: "t1",
    account_id: "a1",
    amount: 12.34,
    iso_currency_code: "CAD",
    date: "2026-12-15",
    authorized_date: "2026-12-14",
    name: "LONDON DRUGS 12 VANCOUVER BC",
    merchant_name: "London Drugs",
    pending: false,
    pending_transaction_id: null,
    personal_finance_category: { primary: "GENERAL_MERCHANDISE", detailed: "GENERAL_MERCHANDISE_PHARMACIES" },
    ...over,
  };
}

const plaidError = (type: string, code: string, status = 400) => ({
  status,
  json: { error_type: type, error_code: code, error_message: "x", request_id: "req-9" },
});

describe("mapping", () => {
  it("flips Plaid's sign into cents and keeps what the pipeline reads", () => {
    expect(toBankTxn(txn())).toEqual({
      providerTxnId: "t1",
      providerAccountId: "a1",
      date: "2026-12-15",
      authorizedDate: "2026-12-14",
      amount: -1234,
      description: "LONDON DRUGS 12 VANCOUVER BC",
      merchantName: "London Drugs",
      pending: false,
      categoryHint: "GENERAL_MERCHANDISE_PHARMACIES",
      currency: "CAD",
    });
    expect(toBankTxn(txn({ amount: -2500.1 })).amount).toBe(250010);
    // Floating point: 0.1 + 0.2 style amounts still round to whole cents.
    expect(toBankTxn(txn({ amount: 19.99 })).amount).toBe(-1999);
  });

  it("links a posted transaction to its pending one, never a pending to another", () => {
    expect(toBankTxn(txn({ pending_transaction_id: "p1" })).pendingProviderTxnId).toBe("p1");
    expect(toBankTxn(txn({ pending: true, pending_transaction_id: "p1" })).pendingProviderTxnId).toBeUndefined();
  });

  it("keeps each amount's and account's currency", () => {
    expect(toBankTxn(txn({ iso_currency_code: "USD" })).currency).toBe("USD");
    expect(toBankTxn(txn({ iso_currency_code: null })).currency).toBeUndefined();
    // Plaid's unofficial codes: three letters stay, anything else never passes for a real currency.
    expect(toBankTxn(txn({ iso_currency_code: null, unofficial_currency_code: "btc" })).currency).toBe("BTC");
    expect(toBankTxn(txn({ iso_currency_code: null, unofficial_currency_code: "DOGE" })).currency).toBe("XXX");
    const account = {
      account_id: "a",
      name: "Scotiabank U.S. Savings",
      type: "depository",
      subtype: "savings",
      mask: "6612",
      balances: { current: 500, iso_currency_code: "USD" },
    };
    expect(toProviderAccount(account)).toEqual({
      providerAccountId: "a",
      name: "Scotiabank U.S. Savings",
      mask: "6612",
      type: "depository",
      subtype: "savings",
      currency: "USD",
    });
    expect(toProviderAccount({ ...account, balances: { current: 500 } }).currency).toBeUndefined();
  });

  it("keeps currencies in Production, and leaves Sandbox's U.S. dollars out", async () => {
    const page = () => ({
      json: {
        added: [txn({ iso_currency_code: "USD" })],
        modified: [],
        removed: [],
        next_cursor: "n",
        has_more: false,
      },
    });
    const accounts = () => ({
      json: {
        accounts: [
          {
            account_id: "a1",
            name: "Checking",
            type: "depository",
            balances: { current: 1, iso_currency_code: "USD" },
          },
        ],
      },
    });
    const production = fakePlaid({ "/transactions/sync": page, "/accounts/get": accounts }, "production").provider;
    const sandbox = fakePlaid({ "/transactions/sync": page, "/accounts/get": accounts }).provider;
    expect((await production.syncPage(ctx, connection())).added[0]!.currency).toBe("USD");
    expect((await production.accounts(ctx, connection())).accounts[0]!.currency).toBe("USD");
    expect((await sandbox.syncPage(ctx, connection())).added[0]!.currency).toBeUndefined();
    expect((await sandbox.accounts(ctx, connection())).accounts[0]!.currency).toBeUndefined();
  });

  it("reads amounts in their currency's minor unit, else the plan's", async () => {
    expect(toBankTxn(txn({ amount: 1234, iso_currency_code: "JPY" })).amount).toBe(-1234);
    expect(toBankTxn(txn({ amount: 1234, iso_currency_code: null }), "JPY").amount).toBe(-1234);
    expect(toBankTxn(txn({ amount: 12.34, iso_currency_code: null }), "USD").amount).toBe(-1234);
    expect(
      toProviderBalance(
        {
          account_id: "a",
          name: "Futsu",
          type: "depository",
          balances: { current: 50000, available: 49000, iso_currency_code: "JPY" },
        },
        1,
      ),
    ).toMatchObject({ current: 50000, available: 49000 });
    // Sandbox's U.S. dollars are taken as the plan's currency, amounts included.
    const page = () => ({
      json: {
        added: [txn({ amount: 1234, iso_currency_code: "USD" })],
        modified: [],
        removed: [],
        next_cursor: "n",
        has_more: false,
      },
    });
    const sandbox = fakePlaid({ "/transactions/sync": page }).provider;
    expect((await sandbox.syncPage({ ...ctx, currency: "JPY" }, connection())).added[0]).toMatchObject({
      amount: -1234,
    });
  });

  it("treats a card's balance as owed and drops its available credit", () => {
    const card = {
      account_id: "a",
      name: "BMO Mastercard",
      type: "credit",
      subtype: "credit card",
      mask: "1001",
      balances: { current: 410.5, available: 9589.5 },
    };
    expect(toProviderBalance(card, 1)).toEqual({ providerAccountId: "a", current: -41050, available: null, asOf: 1 });
    const chequing = { ...card, type: "depository", balances: { current: 100, available: 90 } };
    expect(toProviderBalance(chequing, 1)).toEqual({
      providerAccountId: "a",
      current: 10000,
      available: 9000,
      asOf: 1,
    });
  });
});

describe("linking", () => {
  it("asks for Transactions in Canada with the webhook, and update mode with the token", async () => {
    const { provider, calls } = fakePlaid({
      "/link/token/create": () => ({
        json: { link_token: "link-1", expiration: "2026-12-17T22:00:00Z", request_id: "r" },
      }),
    });
    const session = await provider.createLinkSession(ctx, { mode: "new" });
    expect(session).toEqual({ token: "link-1", expiresAt: Date.parse("2026-12-17T22:00:00Z") });
    expect(calls[0]!.body).toMatchObject({
      products: ["transactions"],
      country_codes: ["CA"],
      language: "en",
      user: { client_user_id: "user-1" },
      webhook: "https://allot.test/api/webhooks/plaid",
      redirect_uri: "https://allot.test/plaid/oauth",
      transactions: { days_requested: 90 },
    });

    await provider.createLinkSession(ctx, { mode: "update", connection: connection(), newAccounts: true });
    expect(calls[1]!.body).toMatchObject({ access_token: "access-1", update: { account_selection_enabled: true } });
    expect(calls[1]!.body).not.toHaveProperty("products");

    // Locally there's no https address for Plaid to send webhooks to; the redirect page still works.
    await provider.createLinkSession({ ...ctx, origin: "http://localhost:5173" }, { mode: "new" });
    expect(calls[2]!.body).not.toHaveProperty("webhook");
    expect(calls[2]!.body).toMatchObject({ redirect_uri: "http://localhost:5173/plaid/oauth" });

    // The household's bank country decides which banks Link offers.
    await provider.createLinkSession({ ...ctx, bankCountry: "US" }, { mode: "new" });
    expect(calls[3]!.body).toMatchObject({ country_codes: ["US"] });
  });

  it("exchanges the public token and names the bank", async () => {
    const { provider } = fakePlaid({
      "/item/public_token/exchange": () => ({ json: { access_token: "access-9", item_id: "item-9", request_id: "r" } }),
      "/item/get": () => ({
        json: { item: { item_id: "item-9", institution_id: "ins_1", institution_name: "Tartan Bank" } },
      }),
      "/accounts/get": () => ({
        json: {
          accounts: [
            {
              account_id: "a1",
              name: "Chequing",
              mask: "0000",
              type: "depository",
              subtype: "checking",
              balances: { current: 1 },
            },
          ],
        },
      }),
    });
    const linked = await provider.completeLink(ctx, { publicToken: "public-1" });
    expect(linked.connection).toEqual({
      providerItemId: "item-9",
      accessToken: "access-9",
      institutionId: "ins_1",
      institutionName: "Tartan Bank",
    });
    expect(linked.accounts).toEqual([
      { providerAccountId: "a1", name: "Chequing", mask: "0000", type: "depository", subtype: "checking" },
    ]);
  });
});

describe("syncing", () => {
  it("pages from Plaid's cursor and remembers where the run started", async () => {
    const { provider, calls } = fakePlaid({
      "/transactions/sync": [
        () => ({ json: { added: [txn()], modified: [], removed: [], next_cursor: "c1", has_more: true } }),
        () => ({
          json: {
            added: [],
            modified: [txn({ amount: 15 })],
            removed: [{ transaction_id: "t0", account_id: "a1" }],
            next_cursor: "c2",
            has_more: false,
          },
        }),
      ],
    });
    const first = await provider.syncPage(ctx, connection());
    expect(calls[0]!.body).not.toHaveProperty("cursor");
    expect(calls[0]!.body).toMatchObject({ count: 100 });
    expect(first.added).toHaveLength(1);
    expect(readCursor(first.nextCursor)).toEqual({ start: null, next: "c1" });

    const second = await provider.syncPage(ctx, connection(first.nextCursor));
    expect(calls[1]!.body).toMatchObject({ cursor: "c1" });
    expect(second.removed).toEqual([{ providerTxnId: "t0" }]);
    expect(second.hasMore).toBe(false);
    expect(readCursor(second.nextCursor)).toEqual({ start: "c2", next: "c2" });
  });

  it("starts the whole run again when Plaid's data changes mid-run", async () => {
    const { provider, calls } = fakePlaid({
      "/transactions/sync": [
        () => plaidError("TRANSACTIONS_ERROR", "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION"),
        () => ({ json: { added: [txn()], modified: [], removed: [], next_cursor: "b1", has_more: true } }),
      ],
    });
    const page = await provider.syncPage(ctx, connection(JSON.stringify({ start: "a0", next: "a2" })));
    expect(calls.map((c) => c.body["cursor"])).toEqual(["a2", "a0"]);
    expect(readCursor(page.nextCursor)).toEqual({ start: "a0", next: "b1" });
  });

  it("keeps the cursor while Plaid isn't ready", async () => {
    const { provider } = fakePlaid({
      "/transactions/sync": () => ({
        json: { added: [], modified: [], removed: [], next_cursor: "", has_more: false },
      }),
    });
    const page = await provider.syncPage(ctx, connection());
    expect(readCursor(page.nextCursor)).toEqual({ start: null, next: null });
  });

  it("puts Plaid's errors in Allot's terms, retrying rate limits first", async () => {
    const cases: [ReturnType<typeof plaidError>, ProviderError["kind"]][] = [
      [plaidError("ITEM_ERROR", "ITEM_LOGIN_REQUIRED"), "login_required"],
      [plaidError("ITEM_ERROR", "ITEM_NOT_FOUND"), "revoked"],
      [plaidError("INSTITUTION_ERROR", "INSTITUTION_DOWN"), "unavailable"],
      [plaidError("API_ERROR", "INTERNAL_SERVER_ERROR", 500), "unavailable"],
      [plaidError("RATE_LIMIT_EXCEEDED", "TRANSACTIONS_SYNC_LIMIT", 429), "rate_limited"],
      [plaidError("INVALID_REQUEST", "MISSING_FIELDS"), "invalid"],
    ];
    for (const [answer, kind] of cases) {
      const { provider, calls } = fakePlaid({ "/transactions/sync": () => answer });
      const err = await provider.syncPage(ctx, connection()).catch((e: unknown) => e);
      expect(err, answer.json.error_code).toBeInstanceOf(ProviderError);
      expect((err as ProviderError).kind).toBe(kind);
      expect((err as ProviderError).detail).toBe(`${answer.json.error_code} (req-9)`);
      // Rate limits and 5xx are tried three times in all.
      expect(calls).toHaveLength(answer.status >= 500 || answer.json.error_type === "RATE_LIMIT_EXCEEDED" ? 3 : 1);
    }
  });

  it("recovers from one rate limit within the call", async () => {
    const { provider } = fakePlaid({
      "/transactions/sync": [
        () => plaidError("RATE_LIMIT_EXCEEDED", "TRANSACTIONS_SYNC_LIMIT", 429),
        () => ({ json: { added: [], modified: [], removed: [], next_cursor: "c", has_more: false } }),
      ],
    });
    await expect(provider.syncPage(ctx, connection())).resolves.toMatchObject({ hasMore: false });
  });
});

describe("webhooks", () => {
  beforeEach(() => clearWebhookKeyCache());

  async function signed(body: string, opts: { iat?: number; hashOf?: string; kid?: string } = {}) {
    const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
    const jwk = await exportJWK(publicKey);
    const hash = [
      ...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(opts.hashOf ?? body))),
    ]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const token = await new SignJWT({ request_body_sha256: hash })
      .setProtectedHeader({ alg: "ES256", kid: opts.kid ?? "kid-1", typ: "JWT" })
      .setIssuedAt(opts.iat ?? Math.floor(ctx.now / 1000))
      .sign(privateKey);
    const { provider, calls } = fakePlaid({
      "/webhook_verification_key/get": () => ({
        json: {
          key: { ...jwk, alg: "ES256", kid: opts.kid ?? "kid-1", use: "sig", created_at: 1, expired_at: null },
          request_id: "r",
        },
      }),
    });
    const request = new Request("https://allot.test/api/webhooks/plaid", {
      method: "POST",
      headers: { "Plaid-Verification": token },
      body,
    });
    return { provider, calls, request };
  }

  const syncBody = JSON.stringify({
    webhook_type: "TRANSACTIONS",
    webhook_code: "SYNC_UPDATES_AVAILABLE",
    item_id: "item-1",
    initial_update_complete: true,
  });

  it("accepts a signed, fresh webhook and puts it in Allot's terms", async () => {
    const { provider, calls, request } = await signed(syncBody);
    const event = await provider.parseWebhook(ctx, request);
    expect(event).toMatchObject({
      providerItemId: "item-1",
      code: "TRANSACTIONS.SYNC_UPDATES_AVAILABLE",
      action: { kind: "sync" },
    });
    expect(event!.bodyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(calls[0]!.body).toMatchObject({ key_id: "kid-1" });
  });

  it("refuses a changed body, an old token and a missing header", async () => {
    const changed = await signed(syncBody, { hashOf: syncBody.replace("item-1", "item-2") });
    expect(await changed.provider.parseWebhook(ctx, changed.request)).toBeNull();

    const old = await signed(syncBody, { iat: Math.floor(ctx.now / 1000) - 6 * 60 });
    expect(await old.provider.parseWebhook(ctx, old.request)).toBeNull();

    const bare = await signed(syncBody);
    const unsigned = new Request(bare.request.url, { method: "POST", body: syncBody });
    expect(await bare.provider.parseWebhook(ctx, unsigned)).toBeNull();
    expect(bare.calls).toHaveLength(0);
  });

  it("knows the item webhooks", async () => {
    const cases: [Record<string, unknown>, unknown][] = [
      [
        { webhook_type: "ITEM", webhook_code: "ERROR", error: { error_code: "ITEM_LOGIN_REQUIRED" } },
        { kind: "status", status: "login_required", detail: "ITEM_LOGIN_REQUIRED" },
      ],
      [
        { webhook_type: "ITEM", webhook_code: "PENDING_DISCONNECT", reason: "INSTITUTION_TOKEN_EXPIRATION" },
        { kind: "status", status: "pending_disconnect", detail: "PENDING_DISCONNECT" },
      ],
      [
        { webhook_type: "ITEM", webhook_code: "USER_PERMISSION_REVOKED" },
        { kind: "status", status: "revoked", detail: "USER_PERMISSION_REVOKED" },
      ],
      [{ webhook_type: "ITEM", webhook_code: "NEW_ACCOUNTS_AVAILABLE", error: null }, { kind: "new_accounts" }],
      [{ webhook_type: "ITEM", webhook_code: "LOGIN_REPAIRED" }, { kind: "sync" }],
      [{ webhook_type: "ITEM", webhook_code: "WEBHOOK_UPDATE_ACKNOWLEDGED" }, { kind: "ignore" }],
      [{ webhook_type: "TRANSACTIONS", webhook_code: "DEFAULT_UPDATE" }, { kind: "ignore" }],
    ];
    for (const [body, action] of cases) {
      const text = JSON.stringify({ ...body, item_id: "item-1" });
      clearWebhookKeyCache();
      const { provider, request } = await signed(text);
      expect((await provider.parseWebhook(ctx, request))?.action, String(body["webhook_code"])).toEqual(action);
    }
  });
});

describe("settings", () => {
  it('treats empty and "none" keys as Plaid not set up', () => {
    const with_ = (id: string, secret: string) => plaidSettings({ ...env, PLAID_CLIENT_ID: id, PLAID_SECRET: secret });
    expect(with_("", "")).toBeNull();
    expect(with_("none", "none")).toBeNull();
    expect(with_("abc", "none")).toBeNull();
    expect(with_("abc", "def")).toEqual({ clientId: "abc", secret: "def", environment: "sandbox" });
  });
});
