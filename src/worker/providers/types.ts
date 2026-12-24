/**
 * Pull providers (technical design §9.1): Plaid, the Fake provider and later SimpleFIN. Allot fetches
 * from them on the daily cron, on a webhook or on "Sync now". Each one turns its source's data into the
 * shared shapes in `domain/bank/types.ts`, and nothing outside `providers/` knows which one it is.
 *
 * Push providers (the browser extension, file import) need no interface here: they send a `PushBatch`
 * to the API, and both kinds go through the same apply pipeline.
 *
 * Providers never see the database's encrypted token or write to Allot's tables: the connections
 * service decrypts the token, passes a `ProviderConnection`, and applies what comes back. The Fake
 * provider keeps its own state in its `fake_*` tables (§9.5), through `ctx.db`.
 */
import type { BankTxn, ProviderAccount, ProviderBalance } from "../../domain/bank/types";
import type { ConnectionProvider } from "../../db/schema";
import type { Db } from "../env";

export interface ProviderContext {
  env: Env;
  db: Db;
  /** Unix milliseconds. Passed in so tests and the Fake clock can set it. */
  now: number;
  /** Who's linking, when someone is: Plaid's `client_user_id` (an opaque ID, nothing personal). */
  userId?: string | null;
  /** The address Allot is served at ("https://allot.example.com"), for links back to it. */
  origin?: string | null;
  /**
   * The plan's currency (ISO 4217). A provider turns decimal amounts into its minor unit, and amounts
   * that don't name a currency are in it. CAD when not given (webhooks, before a plan is known).
   */
  currency?: string;
  /** The household's bank country (ISO 3166-1 alpha-2): the banks offered when linking. CA when not given. */
  bankCountry?: string;
  /** The household's time zone, where "today" is decided. America/Vancouver when not given. */
  timeZone?: string;
}

/** What a provider needs to know about a connection: the decrypted token and where to carry on from. */
export interface ProviderConnection {
  id: string;
  providerItemId: string;
  accessToken: string;
  /** Null before the first sync. */
  cursor: string | null;
}

export type LinkMode =
  | { mode: "new" }
  /** Reconnecting (Plaid's update mode); `newAccounts` also offers accounts the bank added. */
  | { mode: "update"; connection: ProviderConnection; newAccounts?: boolean };

/** What the browser needs to open the provider's link flow (Plaid Link, or the Fake dialog). */
export interface LinkSession {
  token: string;
  /** Unix milliseconds. */
  expiresAt: number;
  /** For a dialog that stands in for the provider's own flow (the Fake bank): the banks to choose from. */
  institutions?: { id: string; name: string }[];
  /** The provider's today, when it keeps its own clock (the Fake bank). */
  today?: string;
}

/** What the link flow hands back to the browser, which sends it on to the Worker. */
export interface LinkResult {
  /** Plaid's public_token; the Fake dialog's chosen institution and login. */
  publicToken: string;
  institutionId?: string;
  /** The masks of the accounts chosen in Link, to spot the same login linked twice before exchanging. */
  accountMasks?: string[];
  /** Plaid Link's `link_session_id`, logged for Plaid support. */
  linkSessionId?: string;
}

/** A new connection, before the service encrypts its token and stores it. */
export interface NewConnection {
  providerItemId: string;
  accessToken: string;
  institutionId: string | null;
  institutionName: string;
}

/** One page of changes since the cursor. The caller applies it, saves `nextCursor`, and loops while `hasMore`. */
export interface SyncPage {
  added: BankTxn[];
  modified: BankTxn[];
  removed: { providerTxnId: string }[];
  nextCursor: string;
  hasMore: boolean;
}

/**
 * A webhook, verified and in Allot's terms. `code` and `bodyHash` are kept in `webhook_events`; the
 * same body twice is dropped.
 */
export interface WebhookEvent {
  providerItemId: string | null;
  /** The provider's own code, for the log: "SYNC_UPDATES_AVAILABLE". */
  code: string;
  /** SHA-256 of the body, hex. */
  bodyHash: string;
  action: WebhookAction;
}

/** What Allot does about a webhook (§9.3 and §9.4, item health). */
export type WebhookAction =
  | { kind: "sync" }
  | {
      kind: "status";
      status: "login_required" | "pending_expiration" | "pending_disconnect" | "revoked";
      detail: string | null;
    }
  | { kind: "new_accounts" }
  /** Known but needs nothing, or not known: logged only. */
  | { kind: "ignore" };

/** Errors providers throw, so the connections service can set the connection's status. */
export class ProviderError extends Error {
  constructor(
    readonly kind: "login_required" | "revoked" | "rate_limited" | "unavailable" | "invalid",
    message: string,
    /** The provider's own code or request ID, for `status_detail` and the log. */
    readonly detail: string | null = null,
  ) {
    super(message);
    this.name = "ProviderError";
  }

  /** Worth trying again later: a sync step retries these with backoff. */
  get retryable(): boolean {
    return this.kind === "rate_limited" || this.kind === "unavailable";
  }
}

export interface PullProvider {
  readonly kind: "pull";
  readonly name: Exclude<ConnectionProvider, "extension">;
  createLinkSession(ctx: ProviderContext, mode: LinkMode): Promise<LinkSession>;
  completeLink(
    ctx: ProviderContext,
    result: LinkResult,
  ): Promise<{ connection: NewConnection; accounts: ProviderAccount[] }>;
  /** One page from `connection.cursor`; the caller loops (§9.3: each page is its own Workflow step). */
  syncPage(ctx: ProviderContext, connection: ProviderConnection): Promise<SyncPage>;
  /** "Sync now": asks the source to look for new data. Plaid answers later with a webhook. */
  refresh(ctx: ProviderContext, connection: ProviderConnection): Promise<void>;
  /**
   * The accounts the login can see now and their balances, in one call (Plaid's /accounts/get, not the
   * paid real-time balance). Run after each sync, to show the bank's balance beside Allot's and keep
   * names and masks current.
   */
  accounts(
    ctx: ProviderContext,
    connection: ProviderConnection,
  ): Promise<{ accounts: ProviderAccount[]; balances: ProviderBalance[] }>;
  /** Verifies the request and puts it in Allot's terms; null if it isn't a real webhook from this provider. */
  parseWebhook(ctx: ProviderContext, request: Request): Promise<WebhookEvent | null>;
  /** Removes the login at the provider (Plaid's /item/remove). Must succeed before Allot forgets the token. */
  remove(ctx: ProviderContext, connection: ProviderConnection): Promise<void>;
}
