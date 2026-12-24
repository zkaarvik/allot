/**
 * The Plaid provider (technical design §9.4). Turns Plaid's Items, accounts and transactions into the
 * shared shapes; the connections service does the rest.
 *
 * - Amounts: Plaid gives decimal amounts in the account's currency with money out positive; Allot keeps
 *   the currency's minor unit (cents, or whole yen) with money in positive. An amount that names no
 *   currency is in the plan's. A card's or loan's balance is what's owed, so it's negated too.
 * - Cursor: Plaid's own, wrapped with the cursor its current run of pages started from. On
 *   `TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION` Plaid asks for the whole run again from there; the
 *   pages already applied come again and change nothing, because applying is idempotent.
 */
import type { BankTxn, ProviderAccount, ProviderBalance } from "../../../domain/bank/types";
import { providerAccountTypes } from "../../../domain/bank/types";
import { type CurrencyCode, fromDecimal } from "../../../domain/money";
import {
  ProviderError,
  type LinkSession,
  type ProviderConnection,
  type ProviderContext,
  type PullProvider,
  type SyncPage,
} from "../types";
import {
  type PlaidAccount,
  PlaidApiError,
  type PlaidClient,
  type PlaidClientOptions,
  type PlaidTransaction,
  accountsSchema,
  createPlaidClient,
  emptySchema,
  exchangeSchema,
  itemSchema,
  linkTokenSchema,
  plaidSettings,
  plaidUrls,
  syncSchema,
  toProviderError,
} from "./client";
import { parsePlaidWebhookBody, verifyPlaidWebhook } from "./webhook";

/** Transactions per page (§19.1: small steps). Plaid allows up to 500. */
export const PLAID_PAGE_SIZE = 100;
/** How far back a new link goes (§9.4). */
export const PLAID_DAYS_REQUESTED = 90;
/** Shown in Plaid Link; at most 30 characters. */
const CLIENT_NAME = "Allot";

interface WrappedCursor {
  /** The cursor this run of pages started from; null for the very first run. */
  start: string | null;
  /** Where the next page starts; null before Plaid has given one. */
  next: string | null;
}

export function readCursor(stored: string | null): WrappedCursor {
  if (!stored) return { start: null, next: null };
  try {
    const parsed = JSON.parse(stored) as Partial<WrappedCursor>;
    if (typeof parsed === "object" && parsed && "next" in parsed)
      return { start: parsed.start ?? null, next: parsed.next ?? null };
  } catch {
    // A bare Plaid cursor, from before it was wrapped.
  }
  return { start: stored, next: stored };
}

/** The plan's currency when Plaid's context doesn't say (tests, webhooks). */
const DEFAULT_CURRENCY = "CAD";

/** A decimal amount from Plaid in its currency's minor unit (12.34 CAD → 1234, 1234 JPY → 1234). */
function minor(amount: number, currency: CurrencyCode): number {
  const value = fromDecimal(amount, currency);
  if (value === null) throw new ProviderError("invalid", `Plaid sent an amount Allot can't read: ${amount}.`, null);
  return value;
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

/**
 * Plaid's currency for an amount: the ISO code, else its unofficial one (crypto, for one). A code that
 * isn't three letters becomes "XXX" (ISO's "no currency"), so it never passes for the plan's currency.
 */
export function plaidCurrency(
  iso: string | null | undefined,
  unofficial: string | null | undefined,
): string | undefined {
  const code = (iso ?? unofficial)?.trim().toUpperCase();
  if (!code) return undefined;
  return /^[A-Z]{3}$/.test(code) ? code : "XXX";
}

/** One Plaid transaction as a `BankTxn`, its amount in the minor unit of its currency, else the plan's. */
export function toBankTxn(t: PlaidTransaction, planCurrency: CurrencyCode = DEFAULT_CURRENCY): BankTxn {
  const description = (t.name ?? t.original_description ?? t.merchant_name ?? "").trim();
  const hint = t.personal_finance_category?.detailed ?? t.personal_finance_category?.primary;
  const currency = plaidCurrency(t.iso_currency_code, t.unofficial_currency_code);
  return {
    providerTxnId: t.transaction_id,
    providerAccountId: t.account_id,
    date: t.date,
    ...(t.authorized_date ? { authorizedDate: t.authorized_date } : {}),
    // Plaid: money out is positive.
    amount: -minor(t.amount, currency ?? planCurrency),
    description: clip(description, 500),
    ...(t.merchant_name ? { merchantName: clip(t.merchant_name, 200) } : {}),
    pending: t.pending,
    ...(!t.pending && t.pending_transaction_id ? { pendingProviderTxnId: t.pending_transaction_id } : {}),
    ...(hint ? { categoryHint: clip(hint, 200) } : {}),
    ...(currency ? { currency } : {}),
  };
}

/**
 * Plaid's Sandbox banks are all in U.S. dollars, and Sandbox has no Canadian data. There, a currency is
 * left out (so it's taken as the plan's, amounts included), or no Sandbox account could feed an
 * account. Production keeps every currency, and one that isn't the plan's is never applied.
 */
function inSandbox<
  T extends { iso_currency_code?: string | null | undefined; unofficial_currency_code?: string | null | undefined },
>(client: PlaidClient, row: T): T {
  if (client.settings.environment !== "sandbox") return row;
  return { ...row, iso_currency_code: null, unofficial_currency_code: null };
}

function accountInSandbox(client: PlaidClient, a: PlaidAccount): PlaidAccount {
  return client.settings.environment === "sandbox" ? { ...a, balances: inSandbox(client, a.balances) } : a;
}

const owedTypes = new Set(["credit", "loan"]);

export function toProviderAccount(a: PlaidAccount): ProviderAccount {
  const type = (providerAccountTypes as readonly string[]).includes(a.type)
    ? (a.type as ProviderAccount["type"])
    : "other";
  const currency = plaidCurrency(a.balances.iso_currency_code, a.balances.unofficial_currency_code);
  return {
    providerAccountId: a.account_id,
    name: clip(a.name || a.official_name || "Account", 200),
    ...(a.mask ? { mask: clip(a.mask, 10) } : {}),
    type,
    ...(a.subtype ? { subtype: clip(a.subtype, 100) } : {}),
    ...(currency ? { currency } : {}),
  };
}

export function toProviderBalance(
  a: PlaidAccount,
  now: number,
  planCurrency: CurrencyCode = DEFAULT_CURRENCY,
): ProviderBalance {
  const owed = owedTypes.has(a.type);
  const currency = plaidCurrency(a.balances.iso_currency_code, a.balances.unofficial_currency_code) ?? planCurrency;
  const cents = (amount: number) => minor(amount, currency);
  const current = a.balances.current ?? null;
  const available = a.balances.available ?? null;
  return {
    providerAccountId: a.account_id,
    current: current === null ? null : owed ? -cents(current) : cents(current),
    // A card's "available" is credit left, not money: only deposit accounts keep it.
    available: available === null || owed ? null : cents(available),
    asOf: now,
  };
}

export interface PlaidProviderOptions extends PlaidClientOptions {
  /** Tests pass a client; otherwise one is made from the Worker's secrets. */
  client?: (env: Env) => PlaidClient;
}

export function createPlaidProvider(options: PlaidProviderOptions = {}): PullProvider {
  function clientFor(env: Env): PlaidClient {
    if (options.client) return options.client(env);
    const settings = plaidSettings(env);
    if (!settings)
      throw new ProviderError(
        "invalid",
        "Plaid isn't set up here: PLAID_CLIENT_ID and PLAID_SECRET are missing.",
        null,
      );
    return createPlaidClient(settings, options);
  }

  /** Runs a call, turning Plaid's errors into `ProviderError`s. */
  async function plaid<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof PlaidApiError) throw toProviderError(err);
      throw err;
    }
  }

  async function syncFrom(client: PlaidClient, accessToken: string, cursor: string | null) {
    return client.call(
      "/transactions/sync",
      { access_token: accessToken, ...(cursor ? { cursor } : {}), count: PLAID_PAGE_SIZE },
      syncSchema,
    );
  }

  return {
    kind: "pull",
    name: "plaid",

    async createLinkSession(ctx: ProviderContext, mode): Promise<LinkSession> {
      const client = clientFor(ctx.env);
      const { webhookUrl, redirectUri } = plaidUrls(ctx.origin);
      const common = {
        client_name: CLIENT_NAME,
        language: "en",
        country_codes: [ctx.bankCountry ?? "CA"],
        user: { client_user_id: ctx.userId ?? "allot" },
        ...(redirectUri ? { redirect_uri: redirectUri } : {}),
      };
      const body =
        mode.mode === "new"
          ? {
              ...common,
              products: ["transactions"],
              transactions: { days_requested: PLAID_DAYS_REQUESTED },
              ...(webhookUrl ? { webhook: webhookUrl } : {}),
            }
          : {
              ...common,
              access_token: mode.connection.accessToken,
              ...(mode.newAccounts ? { update: { account_selection_enabled: true } } : {}),
            };
      const answer = await plaid(() => client.call("/link/token/create", body, linkTokenSchema));
      return { token: answer.link_token, expiresAt: Date.parse(answer.expiration) };
    },

    async completeLink(ctx, result) {
      const client = clientFor(ctx.env);
      const { access_token: accessToken, item_id: itemId } = await plaid(() =>
        client.call("/item/public_token/exchange", { public_token: result.publicToken }, exchangeSchema),
      );
      const [{ item }, { accounts }] = await plaid(() =>
        Promise.all([
          client.call("/item/get", { access_token: accessToken }, itemSchema),
          client.call("/accounts/get", { access_token: accessToken }, accountsSchema),
        ]),
      );
      return {
        connection: {
          providerItemId: itemId,
          accessToken,
          institutionId: item.institution_id ?? result.institutionId ?? null,
          institutionName: item.institution_name ?? "Bank",
        },
        accounts: accounts.map((a) => toProviderAccount(accountInSandbox(client, a))),
      };
    },

    async syncPage(ctx, connection: ProviderConnection): Promise<SyncPage> {
      const client = clientFor(ctx.env);
      const cursor = readCursor(connection.cursor);
      // A run starts where the last one ended.
      const start = cursor.start === cursor.next ? cursor.next : cursor.start;
      let page;
      try {
        page = await syncFrom(client, connection.accessToken, cursor.next);
      } catch (err) {
        if (!(err instanceof PlaidApiError && err.body.error_code === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION")) {
          throw err instanceof PlaidApiError ? toProviderError(err) : err;
        }
        // Plaid's data changed mid-run: the whole run again, from where it started.
        page = await plaid(() => syncFrom(client, connection.accessToken, start));
      }
      // An empty cursor means Plaid isn't ready yet; keep where we were.
      const next = page.next_cursor || cursor.next;
      const wrapped: WrappedCursor = page.has_more ? { start, next } : { start: next, next };
      return {
        added: page.added.map((t) => toBankTxn(inSandbox(client, t), ctx.currency)),
        modified: page.modified.map((t) => toBankTxn(inSandbox(client, t), ctx.currency)),
        removed: page.removed.map((r) => ({ providerTxnId: r.transaction_id })),
        nextCursor: JSON.stringify(wrapped),
        hasMore: page.has_more,
      };
    },

    async refresh(ctx, connection) {
      const client = clientFor(ctx.env);
      await plaid(() => client.call("/transactions/refresh", { access_token: connection.accessToken }, emptySchema));
    },

    async accounts(ctx, connection) {
      const client = clientFor(ctx.env);
      const { accounts } = await plaid(() =>
        client.call("/accounts/get", { access_token: connection.accessToken }, accountsSchema),
      );
      const shown = accounts.map((a) => accountInSandbox(client, a));
      return {
        accounts: shown.map(toProviderAccount),
        balances: shown.map((a) => toProviderBalance(a, ctx.now, ctx.currency)),
      };
    },

    async parseWebhook(ctx, request) {
      const client = clientFor(ctx.env);
      const verified = await plaid(() => verifyPlaidWebhook(client, request, ctx.now));
      if (!verified) return null;
      return parsePlaidWebhookBody(verified.body, verified.bodyHash);
    },

    async remove(ctx, connection) {
      const client = clientFor(ctx.env);
      await plaid(() => client.call("/item/remove", { access_token: connection.accessToken }, emptySchema));
    },
  };
}

export const plaidProvider = createPlaidProvider();
