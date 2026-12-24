/**
 * The `SyncConnection` Workflow (technical design §9.3): one bank sync, each page as two durable steps
 * (fetch, then apply) and a last step for balances. Steps are small and safe to repeat (§19.1): a step
 * stopped for CPU, or failing on a bank that's down or a rate limit, is tried again with backoff; the
 * apply step checks the cursor, so a page is never applied twice. A sync that still fails after its
 * retries sets the connection's status to `error`, and the connection shows Sync now.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "../../db/schema";
import { applySyncPage, failSync, fetchSyncPage, finishSync } from "../services/connections";

import type { SyncParams } from "./start";

/** The most pages one sync takes, so a provider that never says it's done can't run forever. */
const MAX_PAGES = 50;

const STEP = { retries: { limit: 10, delay: "10 seconds", backoff: "exponential" }, timeout: "2 minutes" } as const;

export class SyncConnection extends WorkflowEntrypoint<Env, SyncParams> {
  override async run(event: Readonly<WorkflowEvent<SyncParams>>, step: WorkflowStep) {
    const { connectionId } = event.payload;
    const ctx = () => ({ env: this.env, db: drizzle(this.env.DB, { schema }), userId: null, now: Date.now() });
    let pages = 0;
    try {
      for (let n = 0; n < MAX_PAGES; n++) {
        const fetched = await step.do(`fetch ${n}`, STEP, () => fetchSyncPage(ctx(), connectionId));
        if (fetched.kind === "stopped") return { status: fetched.status, pages };
        const { applied, hasMore } = await step.do(`apply ${n}`, STEP, async () => {
          const result = await applySyncPage(ctx(), connectionId, fetched);
          // Only what the log needs, so the step's stored output stays small.
          return {
            applied: result.applied ? { inserted: result.applied.inserted, posted: result.applied.posted } : null,
            hasMore: result.hasMore,
          };
        });
        if (applied) pages++;
        if (!hasMore) break;
      }
      const finished = await step.do("finish", STEP, () => finishSync(ctx(), connectionId));
      return { status: finished.status, pages };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await step.do("record the failure", () => failSync(ctx(), connectionId, message));
      throw err;
    }
  }
}
