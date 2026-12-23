/**
 * The daily sync (technical design §9.3): starts a `SyncConnection` instance for every Plaid link whose
 * status is `ok`. Never paused, removed or revoked ones, nor ones waiting for a sign-in. The Fake bank
 * syncs when its clock moves, so it's left out.
 *
 * With no such links, or no Plaid keys (`PLAID_CLIENT_ID` or `PLAID_SECRET` empty or "none"), it starts
 * nothing: the cron's one daily run reads the connections table and logs `{"dailySync":0}`. No
 * Workflow instance, no call to Plaid.
 */
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "../../db/schema";
import { type SyncParams, workflowStarter } from "../workflows/start";
import { availableProviders } from "./connections";

export interface DailySyncResult {
  started: number;
  alreadyStarted: number;
  failed: number;
}

export async function runDailySync(env: Env, workflow: Workflow<SyncParams>): Promise<DailySyncResult> {
  // Only real banks whose provider is set up here; SimpleFIN joins this list when it's built.
  const providers = availableProviders(env).filter((p) => p === "plaid");
  const result: DailySyncResult = { started: 0, alreadyStarted: 0, failed: 0 };
  if (providers.length > 0) {
    const db = drizzle(env.DB, { schema });
    const links = await db.query.connections.findMany({
      columns: { id: true },
      where: and(eq(schema.connections.status, "ok"), inArray(schema.connections.provider, providers)),
    });
    const starter = workflowStarter(workflow);
    const outcomes = await Promise.allSettled(links.map((l) => starter.start(l.id, "cron")));
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") {
        result.failed++;
        console.error("Daily sync didn't start", outcome.reason);
      } else if (outcome.value === "started") result.started++;
      else result.alreadyStarted++;
    }
  }
  console.log(JSON.stringify({ dailySync: result.started, ...result }));
  return result;
}
