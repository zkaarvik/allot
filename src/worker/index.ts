import { drizzle } from "drizzle-orm/d1";
import * as schema from "../db/schema";
import { BACKUP_CRON } from "../domain/backupSchedule";
import { createApp } from "./app";
import { runWeeklyBackup } from "./services/backupStatus";
import { runDailySync } from "./services/dailySync";
import { finishClearing } from "./services/importYnab";
import { enterDueEverywhere } from "./services/scheduled";
import { backupWorkflowOf, syncWorkflowOf } from "./workflows/start";

export { BackupDatabase } from "./workflows/backupDatabase";
export { SyncConnection } from "./workflows/syncConnection";

const app = createApp();

export default {
  fetch: app.fetch,
  /** The weekly cron makes a backup (§16). The daily one enters scheduled transactions due today, finishes emptying plans whose import was stopped (§10.4) and syncs every bank link that's ok (technical design §9.3). */
  scheduled(controller, env, ctx) {
    if (controller.cron === BACKUP_CRON) {
      const backups = backupWorkflowOf(ctx);
      if (!backups) throw new Error("The BackupDatabase Workflow isn't available.");
      ctx.waitUntil(runWeeklyBackup(env, drizzle(env.DB, { schema }), backups, Date.now()));
      return;
    }
    ctx.waitUntil(enterDueEverywhere(env));
    ctx.waitUntil(finishClearing(env));
    const workflow = syncWorkflowOf(ctx);
    if (!workflow) throw new Error("The SyncConnection Workflow isn't available.");
    ctx.waitUntil(runDailySync(env, workflow));
  },
} satisfies ExportedHandler<Env>;
