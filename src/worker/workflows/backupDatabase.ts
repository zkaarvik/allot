/**
 * The `BackupDatabase` Workflow (technical design §16): saves the database to R2, one page a step. Steps
 * are safe to repeat (§19.1). The free plan allows 50 D1 queries per invocation and Cloudflare doesn't say
 * whether that's per step or per instance, so an instance saves `PAGES_PER_INSTANCE` pages at most and then
 * starts another to carry on.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "../../db/schema";
import { type BackupProgress, finishBackup, saveNextPage, startBackup } from "../services/backup";
import { backupDone, backupFailed } from "../services/backupStatus";
import { type BackupParams, backupWorkflowOf, createOnce } from "./start";

/** With the queries to start and finish, well under 50. */
const PAGES_PER_INSTANCE = 40;

const STEP = { retries: { limit: 10, delay: "10 seconds", backoff: "exponential" }, timeout: "2 minutes" } as const;

export class BackupDatabase extends WorkflowEntrypoint<Env, BackupParams> {
  override async run(event: Readonly<WorkflowEvent<BackupParams>>, step: WorkflowStep) {
    try {
      return await this.save(event, step);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await step.do("record the failure", () => backupFailed(this.db(), event.payload.backup, message, Date.now()));
      throw err;
    }
  }

  private db() {
    return drizzle(this.env.DB, { schema });
  }

  private async save(event: Readonly<WorkflowEvent<BackupParams>>, step: WorkflowStep) {
    const { backup, attempt, part } = event.payload;
    let progress: BackupProgress =
      event.payload.progress ?? (await step.do("start", STEP, () => startBackup(this.env, Date.now())));
    for (let n = 1; n <= PAGES_PER_INSTANCE && !progress.done; n++) {
      const reached = progress;
      progress = await step.do(`page ${n}`, STEP, () => saveNextPage(this.env, backup, reached));
    }
    const carryOn = (params: BackupParams) =>
      step.do("carry on in another instance", STEP, async () => {
        const workflow = backupWorkflowOf(this.ctx);
        if (!workflow) throw new Error("The BackupDatabase Workflow isn't available.");
        await createOnce(workflow, `${backup}-${params.attempt}-${params.part}`, params);
      });
    if (!progress.done) {
      await carryOn({ backup, attempt, part: part + 1, progress });
      return { backup, status: "carried_on" };
    }

    // A plan changed meanwhile: make it once more, and keep that one whatever happens.
    const last = attempt > 1;
    const rows = progress.tables.reduce((sum, t) => sum + t.rows, 0);
    const { kept, clean } = await step.do("finish", STEP, async () => {
      const now = Date.now();
      const result = await finishBackup(this.env, backup, progress, { now, keepChanged: last });
      if (result.kept) await backupDone(this.db(), backup, { clean: result.clean, rows, bytes: progress.bytes }, now);
      return result;
    });
    if (!kept) {
      await carryOn({ backup, attempt: attempt + 1, part: 1 });
      return { backup, status: "started_again" };
    }
    console.log(JSON.stringify({ backup, clean, rows, pages: progress.tables.reduce((sum, t) => sum + t.pages, 0) }));
    return { backup, status: "done", clean, rows };
  }
}
