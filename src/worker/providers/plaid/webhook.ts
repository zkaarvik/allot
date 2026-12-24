/**
 * Plaid webhooks (technical design §9.4): verify, then put in Allot's terms.
 *
 * Verifying, as Plaid describes it:
 * 1. The `Plaid-Verification` header is a JWT; its header must say ES256 and give a `kid`.
 * 2. The key comes from `/webhook_verification_key/get`, cached by `kid` (an expired key is refused).
 * 3. The signature is checked with that key, and `iat` must be at most 5 minutes old.
 * 4. The SHA-256 of the body exactly as received must equal the `request_body_sha256` claim.
 */
import { decodeProtectedHeader, importJWK, jwtVerify, type JWK } from "jose";
import { z } from "zod";
import type { WebhookAction, WebhookEvent } from "../types";
import { type PlaidClient, verificationKeySchema } from "./client";

const MAX_AGE_SECONDS = 5 * 60;

interface CachedKey {
  key: CryptoKey | Uint8Array;
  expiredAt: number | null;
}

/** Keys by `kid`, for the life of the isolate. */
const keyCache = new Map<string, CachedKey>();

/** For tests. */
export function clearWebhookKeyCache() {
  keyCache.clear();
}

async function verificationKey(client: PlaidClient, kid: string): Promise<CachedKey> {
  const cached = keyCache.get(kid);
  if (cached) return cached;
  const { key } = await client.call("/webhook_verification_key/get", { key_id: kid }, verificationKeySchema);
  const jwk: JWK = { kty: key.kty, crv: key.crv, x: key.x, y: key.y, alg: key.alg };
  const entry = { key: await importJWK(jwk, "ES256"), expiredAt: key.expired_at ?? null };
  keyCache.set(kid, entry);
  return entry;
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function equalInConstantTime(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const claimsSchema = z.object({ iat: z.number(), request_body_sha256: z.string() });

/**
 * Checks a request really came from Plaid. Answers the raw body and its hash when it did, or null.
 * Never throws for a bad request; a failure to fetch the key does throw, so Plaid sends it again.
 */
export async function verifyPlaidWebhook(
  client: PlaidClient,
  request: Request,
  now: number,
): Promise<{ body: string; bodyHash: string } | null> {
  const token = request.headers.get("Plaid-Verification");
  if (!token) return null;
  let kid: string | undefined;
  try {
    const header = decodeProtectedHeader(token);
    if (header.alg !== "ES256") return null;
    kid = header.kid;
  } catch {
    return null;
  }
  if (!kid) return null;

  const { key, expiredAt } = await verificationKey(client, kid);
  if (expiredAt !== null && expiredAt * 1000 <= now) return null;

  let claims: z.infer<typeof claimsSchema>;
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["ES256"],
      maxTokenAge: MAX_AGE_SECONDS,
      currentDate: new Date(now),
    });
    const parsed = claimsSchema.safeParse(payload);
    if (!parsed.success) return null;
    claims = parsed.data;
  } catch {
    return null;
  }

  const raw = await request.arrayBuffer();
  const bodyHash = await sha256Hex(raw);
  if (!equalInConstantTime(bodyHash, claims.request_body_sha256)) return null;
  return { body: new TextDecoder().decode(raw), bodyHash };
}

const bodySchema = z.object({
  webhook_type: z.string(),
  webhook_code: z.string(),
  item_id: z.string().nullish(),
  error: z.object({ error_code: z.string() }).nullish(),
});

/** What Allot does about each Plaid webhook (§9.4, item health). */
export function plaidWebhookAction(type: string, code: string, errorCode: string | null): WebhookAction {
  if (type === "TRANSACTIONS" && code === "SYNC_UPDATES_AVAILABLE") return { kind: "sync" };
  if (type !== "ITEM") return { kind: "ignore" };
  switch (code) {
    case "ERROR":
      if (errorCode === "ITEM_LOGIN_REQUIRED") return { kind: "status", status: "login_required", detail: errorCode };
      return { kind: "ignore" };
    case "PENDING_EXPIRATION":
      return { kind: "status", status: "pending_expiration", detail: code };
    case "PENDING_DISCONNECT":
      return { kind: "status", status: "pending_disconnect", detail: code };
    case "USER_PERMISSION_REVOKED":
      return { kind: "status", status: "revoked", detail: code };
    case "NEW_ACCOUNTS_AVAILABLE":
      return { kind: "new_accounts" };
    case "LOGIN_REPAIRED":
      // Fixed outside Allot (in another app using Plaid): sync, which sets the status back to ok.
      return { kind: "sync" };
    default:
      // USER_ACCOUNT_REVOKED, WEBHOOK_UPDATE_ACKNOWLEDGED and the rest: logged only.
      return { kind: "ignore" };
  }
}

/** Puts a verified body in Allot's terms; null if it isn't a Plaid webhook body. */
export function parsePlaidWebhookBody(body: string, bodyHash: string): WebhookEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return null;
  const { webhook_type: type, webhook_code: code, item_id: itemId, error } = parsed.data;
  return {
    providerItemId: itemId ?? null,
    code: `${type}.${code}`,
    bodyHash,
    action: plaidWebhookAction(type, code, error?.error_code ?? null),
  };
}
