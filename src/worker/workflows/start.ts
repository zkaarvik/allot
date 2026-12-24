/**
 * Starting background work: a bank sync as a `SyncConnection` Workflow instance (technical design §9.3) and
 * a backup as a `BackupDatabase` one (§16). Kept apart from the Workflow classes so services can start them
 * without importing them.
 */
import { backupName } from "../../domain/backup";
import type { BackupProgress } from "../services/backup";

export interface SyncParams {
  connectionId: string;
  /** Why it started, for the log. */
  reason: SyncReason;
}

export type SyncReason = "cron" | "webhook" | "sync_now" | "relink";

/** Starts syncs as Workflow instances. */
export interface SyncStarter {
  start(connectionId: string, reason: SyncReason): Promise<"started" | "already_started">;
}

/**
 * One instance per connection per minute: a burst of webhooks, or Sync now pressed twice, starts one
 * sync. Two syncs at once would still be safe (the cursor check), only wasteful.
 */
export function workflowStarter(workflow: Workflow<SyncParams>): SyncStarter {
  return {
    async start(connectionId, reason) {
      const id = `${connectionId}-${Math.floor(Date.now() / 60_000)}`;
      return createOnce(workflow, id, { connectionId, reason });
    },
  };
}

/** Starts an instance, unless one with this ID was started before. */
export async function createOnce<T>(
  workflow: Workflow<T>,
  id: string,
  params: T,
): Promise<"started" | "already_started"> {
  try {
    await workflow.create({ id, params });
    return "started";
  } catch (err) {
    if (err instanceof Error && /already exists|already_exists|duplicate/i.test(err.message)) return "already_started";
    throw err;
  }
}

export interface BackupParams {
  /** The backup's name, which is also its folder. */
  backup: string;
  /** 2 when the first one changed while it was being made. */
  attempt: number;
  /** Counts the instances one attempt takes. */
  part: number;
  /** Where the instance before got to. */
  progress?: BackupProgress;
}

/** Starts a backup and answers its name. Asking twice in a minute starts one. */
export async function startBackupWorkflow(workflow: Workflow<BackupParams>, now: number): Promise<string> {
  const backup = backupName(now);
  await createOnce(workflow, `${backup}-1-1`, { backup, attempt: 1, part: 1 });
  return backup;
}

/**
 * A Workflow from an execution context's `exports`, or null where there's none (tests calling
 * `app.request`). `ctx.exports` isn't typed here: the config names its entry point by path, to avoid a
 * type cycle with the generated Env, so the types can't see this module's exports.
 */
function workflowOf<T>(ctx: { readonly exports?: unknown } | null | undefined, name: string): Workflow<T> | null {
  const workflow = (ctx?.exports as Record<string, unknown> | undefined)?.[name];
  return workflow && typeof (workflow as Workflow).create === "function" ? (workflow as Workflow<T>) : null;
}

export const syncWorkflowOf = (ctx: Parameters<typeof workflowOf>[0]) => workflowOf<SyncParams>(ctx, "SyncConnection");
export const backupWorkflowOf = (ctx: Parameters<typeof workflowOf>[0]) =>
  workflowOf<BackupParams>(ctx, "BackupDatabase");
