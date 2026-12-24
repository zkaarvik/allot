/**
 * A small client for Plaid's REST API (technical design §9.4): `fetch`, not Plaid's Node SDK (it's
 * built on axios). Every response is checked with zod, keeping only the fields Allot reads, and every
 * call logs Plaid's `request_id`. Rate limits and Plaid's own 5xx errors are retried here with backoff
 * a few times; anything left over becomes a `ProviderError`, and the sync step retries the retryable
 * ones later.
 */
import { z } from "zod";
import { ProviderError } from "../types";

export type PlaidEnvironment = "sandbox" | "production";

const HOSTS: Record<PlaidEnvironment, string> = {
  sandbox: "https://sandbox.plaid.com",
  production: "https://production.plaid.com",
};

export interface PlaidSettings {
  clientId: string;
  secret: string;
  environment: PlaidEnvironment;
}

/** A secret's value, or null when it's empty or "none" (how a deployment without Plaid keys sets them). */
function secretValue(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.toLowerCase() !== "none" ? trimmed : null;
}

/**
 * Plaid's settings; null when Plaid isn't set up here. The keys are the secrets `PLAID_CLIENT_ID` and
 * `PLAID_SECRET`; the environment follows the build (`PLAID_ENV`: Sandbox in development and tests,
 * Production when deployed).
 */
export function plaidSettings(env: Env): PlaidSettings | null {
  const clientId = secretValue(env.PLAID_CLIENT_ID);
  const secret = secretValue(env.PLAID_SECRET);
  if (!clientId || !secret) return null;
  const environment = env.PLAID_ENV;
  if (!(environment in HOSTS)) throw new Error(`PLAID_ENV must be sandbox or production, not "${environment}".`);
  return { clientId, secret, environment };
}

/**
 * Where Plaid sends webhooks and OAuth banks send people back, from the address Allot is served at.
 * The webhook needs an https address Plaid can reach, so it's left out locally (http://localhost).
 * The redirect page must be on the Plaid Dashboard's allowed list for that address.
 */
export function plaidUrls(origin: string | null | undefined): {
  webhookUrl: string | null;
  redirectUri: string | null;
} {
  if (!origin) return { webhookUrl: null, redirectUri: null };
  return {
    webhookUrl: origin.startsWith("https://") ? `${origin}/api/webhooks/plaid` : null,
    redirectUri: `${origin}/plaid/oauth`,
  };
}

const plaidErrorSchema = z.object({
  error_type: z.string(),
  error_code: z.string(),
  error_message: z.string().nullish(),
  display_message: z.string().nullish(),
  request_id: z.string().nullish(),
});
export type PlaidErrorBody = z.infer<typeof plaidErrorSchema>;

/** A Plaid error answer, before it's put in Allot's terms. Kept so callers can act on the exact code. */
export class PlaidApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: PlaidErrorBody,
  ) {
    super(`Plaid ${body.error_type}/${body.error_code}: ${body.error_message ?? ""}`);
    this.name = "PlaidApiError";
  }
}

const LOGIN_CODES = new Set([
  "ITEM_LOGIN_REQUIRED",
  "INVALID_UPDATED_USERNAME",
  "PENDING_DISCONNECT",
  "ITEM_LOCKED",
  "USER_SETUP_REQUIRED",
  "MFA_NOT_SUPPORTED",
  "INSUFFICIENT_CREDENTIALS",
]);
const REVOKED_CODES = new Set([
  "ITEM_NOT_FOUND",
  "ACCESS_NOT_GRANTED",
  "USER_PERMISSION_REVOKED",
  "INVALID_ACCESS_TOKEN",
  "ITEM_NO_LONGER_AVAILABLE",
]);
const UNAVAILABLE_CODES = new Set([
  "INSTITUTION_DOWN",
  "INSTITUTION_NOT_RESPONDING",
  "INSTITUTION_NOT_AVAILABLE",
  "PRODUCT_NOT_READY",
  "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION",
  "INTERNAL_SERVER_ERROR",
  "PLANNED_MAINTENANCE",
]);

/** Puts a Plaid error in Allot's terms (`ProviderError`), keeping Plaid's code and request ID as the detail. */
export function toProviderError(err: PlaidApiError): ProviderError {
  const { error_type: type, error_code: code, request_id: requestId } = err.body;
  const detail = requestId ? `${code} (${requestId})` : code;
  if (type === "RATE_LIMIT_EXCEEDED")
    return new ProviderError("rate_limited", "Too many requests to Plaid. Try again in a few minutes.", detail);
  if (LOGIN_CODES.has(code)) return new ProviderError("login_required", "Sign in to the bank again.", detail);
  if (REVOKED_CODES.has(code))
    return new ProviderError("revoked", "The bank login was removed or access was withdrawn.", detail);
  if (UNAVAILABLE_CODES.has(code) || type === "INSTITUTION_ERROR" || type === "API_ERROR" || err.status >= 500) {
    return new ProviderError("unavailable", "The bank or Plaid isn't answering. Try again in a few minutes.", detail);
  }
  return new ProviderError(
    "invalid",
    err.body.error_message
      ? `Plaid refused the request. It said: "${err.body.error_message}"`
      : "Plaid refused the request.",
    detail,
  );
}

export interface PlaidClientOptions {
  /** Defaults to the global fetch; tests pass their own. */
  fetch?: typeof fetch;
  /** Waits between retries; tests make it instant. */
  sleep?: (ms: number) => Promise<void>;
  /** Retries of rate limits and 5xx within one call. */
  retries?: number;
  log?: (line: Record<string, unknown>) => void;
}

export interface PlaidClient {
  readonly settings: PlaidSettings;
  call<T extends z.ZodType>(path: string, body: Record<string, unknown>, schema: T): Promise<z.infer<T>>;
}

export function createPlaidClient(settings: PlaidSettings, options: PlaidClientOptions = {}): PlaidClient {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const retries = options.retries ?? 2;
  const log = options.log ?? ((line) => console.log(JSON.stringify(line)));

  return {
    settings,
    async call(path, body, schema) {
      for (let attempt = 0; ; attempt++) {
        let response: Response;
        try {
          response = await doFetch(`${HOSTS[settings.environment]}${path}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "PLAID-CLIENT-ID": settings.clientId,
              "PLAID-SECRET": settings.secret,
            },
            body: JSON.stringify(body),
          });
        } catch (err) {
          if (attempt < retries) {
            await sleep(500 * 2 ** attempt);
            continue;
          }
          throw new ProviderError(
            "unavailable",
            "Allot couldn't reach Plaid. Try again in a few minutes.",
            err instanceof Error ? err.message : null,
          );
        }
        const json: unknown = await response.json().catch(() => null);
        const requestId = (json as { request_id?: unknown } | null)?.request_id;
        if (response.ok) {
          log({ plaid: path, status: response.status, request_id: requestId ?? null });
          const parsed = schema.safeParse(json);
          if (!parsed.success) {
            throw new ProviderError(
              "invalid",
              "Plaid's answer wasn't in the shape Allot expects.",
              `${path}: ${parsed.error.issues[0]?.path.join(".") ?? ""}`,
            );
          }
          return parsed.data;
        }
        const error = plaidErrorSchema.safeParse(json);
        const apiError = new PlaidApiError(
          response.status,
          error.success
            ? error.data
            : { error_type: "API_ERROR", error_code: `HTTP_${response.status}`, error_message: null, request_id: null },
        );
        log({
          plaid: path,
          status: response.status,
          request_id: requestId ?? null,
          error_type: apiError.body.error_type,
          error_code: apiError.body.error_code,
        });
        const retryable = apiError.body.error_type === "RATE_LIMIT_EXCEEDED" || response.status >= 500;
        if (retryable && attempt < retries) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw apiError;
      }
    },
  };
}

// ---- Response shapes: only what Allot reads ----

export const linkTokenSchema = z.object({ link_token: z.string(), expiration: z.string() });

export const exchangeSchema = z.object({ access_token: z.string(), item_id: z.string() });

export const itemSchema = z.object({
  item: z.object({
    item_id: z.string(),
    institution_id: z.string().nullish(),
    institution_name: z.string().nullish(),
  }),
});

export const plaidAccountSchema = z.object({
  account_id: z.string(),
  name: z.string(),
  official_name: z.string().nullish(),
  mask: z.string().nullish(),
  type: z.string(),
  subtype: z.string().nullish(),
  balances: z.object({
    current: z.number().nullish(),
    available: z.number().nullish(),
    iso_currency_code: z.string().nullish(),
    unofficial_currency_code: z.string().nullish(),
  }),
});
export type PlaidAccount = z.infer<typeof plaidAccountSchema>;

export const accountsSchema = z.object({ accounts: z.array(plaidAccountSchema) });

export const plaidTransactionSchema = z.object({
  transaction_id: z.string(),
  account_id: z.string(),
  /** Dollars; positive is money out. */
  amount: z.number(),
  iso_currency_code: z.string().nullish(),
  unofficial_currency_code: z.string().nullish(),
  date: z.string(),
  authorized_date: z.string().nullish(),
  name: z.string().nullish(),
  original_description: z.string().nullish(),
  merchant_name: z.string().nullish(),
  pending: z.boolean(),
  pending_transaction_id: z.string().nullish(),
  personal_finance_category: z.object({ primary: z.string(), detailed: z.string().nullish() }).nullish(),
});
export type PlaidTransaction = z.infer<typeof plaidTransactionSchema>;

export const syncSchema = z.object({
  added: z.array(plaidTransactionSchema),
  modified: z.array(plaidTransactionSchema),
  removed: z.array(z.object({ transaction_id: z.string(), account_id: z.string().nullish() })),
  next_cursor: z.string(),
  has_more: z.boolean(),
  transactions_update_status: z.string().nullish(),
});

export const emptySchema = z.object({ request_id: z.string().nullish() });

export const verificationKeySchema = z.object({
  key: z.object({
    alg: z.string(),
    crv: z.string(),
    kid: z.string(),
    kty: z.string(),
    use: z.string().nullish(),
    x: z.string(),
    y: z.string(),
    created_at: z.number().nullish(),
    expired_at: z.number().nullish(),
  }),
});

export const sandboxPublicTokenSchema = z.object({ public_token: z.string() });
