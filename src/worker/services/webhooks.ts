/**
 * Webhooks from pull providers (technical design §9.3 and §9.4). The route verifies the request through
 * the provider and answers straight away; this does the work afterwards: drops repeats by the body's
 * hash, finds the connection by the provider's item ID, then syncs or sets the connection's status.
 * Webhooks for a paused, removed or revoked connection are recorded and otherwise ignored.
 */
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import * as s from "../../db/schema";
import type { Db } from "../env";
import type { WebhookEvent } from "../providers/types";
import type { SyncParams } from "../workflows/start";
import { type PullProviderName, requestSync } from "./connections";

export interface WebhookContext {
  env: Env;
  db: Db;
  now: number;
  /** The bank sync Workflow; null syncs within the request (tests). */
  workflow: Workflow<SyncParams> | null;
}

export type WebhookOutcome =
  | { kind: "repeat" }
  | { kind: "no_connection" }
  | { kind: "stopped"; status: s.ConnectionStatus }
  | { kind: "synced"; status: s.ConnectionStatus }
  | { kind: "sync_started" }
  | { kind: "status"; status: s.ConnectionStatus }
  | { kind: "new_accounts" }
  | { kind: "ignored" };

/** Statuses a webhook can't change: the person stopped it, or the bank login is gone. */
const STOPPED: ReadonlySet<s.ConnectionStatus> = new Set(["paused", "removed", "revoked"]);

export async function handleWebhook(
  ctx: WebhookContext,
  provider: PullProviderName,
  event: WebhookEvent,
): Promise<WebhookOutcome> {
  const eventId = ulid(ctx.now);
  const inserted = await ctx.db
    .insert(s.webhookEvents)
    .values({
      id: eventId,
      provider,
      providerItemId: event.providerItemId,
      code: event.code,
      bodyHash: event.bodyHash,
      receivedAt: ctx.now,
    })
    .onConflictDoNothing()
    .returning({ id: s.webhookEvents.id });
  if (inserted.length === 0) return { kind: "repeat" };

  const outcome = await act(ctx, provider, event);
  await ctx.db.update(s.webhookEvents).set({ processedAt: Date.now() }).where(eq(s.webhookEvents.id, eventId));
  return outcome;
}

async function act(ctx: WebhookContext, provider: PullProviderName, event: WebhookEvent): Promise<WebhookOutcome> {
  if (event.action.kind === "ignore") return { kind: "ignored" };
  if (!event.providerItemId) return { kind: "no_connection" };
  const connection = await ctx.db.query.connections.findFirst({
    where: and(eq(s.connections.provider, provider), eq(s.connections.providerItemId, event.providerItemId)),
  });
  if (!connection) return { kind: "no_connection" };
  if (STOPPED.has(connection.status)) return { kind: "stopped", status: connection.status };

  switch (event.action.kind) {
    case "sync": {
      const result = await requestSync(
        { env: ctx.env, db: ctx.db, userId: null, now: ctx.now },
        connection.id,
        ctx.workflow,
        "webhook",
      );
      return result.background ? { kind: "sync_started" } : { kind: "synced", status: result.status };
    }
    case "status": {
      const { status, detail } = event.action;
      await ctx.db
        .update(s.connections)
        .set({ status, statusDetail: detail, updatedAt: ctx.now })
        .where(eq(s.connections.id, connection.id));
      return { kind: "status", status };
    }
    case "new_accounts":
      await ctx.db
        .update(s.connections)
        .set({ newAccountsAt: ctx.now, updatedAt: ctx.now })
        .where(eq(s.connections.id, connection.id));
      return { kind: "new_accounts" };
  }
}
