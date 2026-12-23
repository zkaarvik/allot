/** Backups, under /api/backups (technical design §16): how they're going, and making one now. */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { backupStatus, requestBackup } from "../services/backupStatus";
import { backupWorkflowOf } from "../workflows/start";

export const backupRoutes = new Hono<AppEnv>()
  .get("/", async (c) => c.json(await backupStatus(c.env, c.var.db, Date.now())))
  .post("/", async (c) => {
    const workflow = backupWorkflowOf(c.executionCtx);
    if (!workflow) throw new Error("The BackupDatabase Workflow isn't available.");
    return c.json({ backup: await requestBackup(c.env, c.var.db, workflow, Date.now()) }, 202);
  });
