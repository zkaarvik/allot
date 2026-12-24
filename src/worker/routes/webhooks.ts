/**
 * Webhooks, at POST /api/webhooks/:provider (technical design §9.4). Not behind sign-in: Plaid can't
 * sign in, so the provider verifies each request instead (Plaid's signed JWT). In production,
 * Cloudflare Access needs a bypass for this path only.
 *
 * The request is verified, then answered with 200 at once; the work runs afterwards (`waitUntil`).
 * Anything unverified gets 401 and nothing is recorded.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { apiError } from "../errors";
import { type PullProviderName, pullProvider } from "../services/connections";
import { ServiceError } from "../services/errors";
import { handleWebhook } from "../services/webhooks";
import { syncWorkflow } from "./shared";

const PROVIDERS = new Set<string>(["plaid", "fake"]);

export const webhookRoutes = new Hono<AppEnv>().post("/:provider", async (c) => {
  const name = c.req.param("provider");
  if (!PROVIDERS.has(name)) return apiError(c, 404, "not_found", "There's nothing at this address.");
  let provider;
  try {
    provider = pullProvider(c.env, name);
  } catch (err) {
    if (err instanceof ServiceError) return apiError(c, 404, "not_found", "There's nothing at this address.");
    throw err;
  }
  const now = Date.now();
  const event = await provider.parseWebhook({ env: c.env, db: c.var.db, now }, c.req.raw);
  if (!event) return apiError(c, 401, "webhook_not_verified", "This webhook couldn't be verified.");

  const work = handleWebhook(
    { env: c.env, db: c.var.db, now, workflow: syncWorkflow(c) },
    name as PullProviderName,
    event,
  ).catch((err: unknown) => {
    console.error("Webhook failed", { provider: name, code: event.code, item: event.providerItemId }, err);
  });
  let executionCtx: { waitUntil(promise: Promise<unknown>): void } | null = null;
  try {
    executionCtx = c.executionCtx;
  } catch {
    // No execution context (tests calling app.request): do the work before answering.
  }
  if (executionCtx) executionCtx.waitUntil(work);
  else await work;
  return c.json({ received: true });
});
