/**
 * Starting backups and how they went (technical design §16): what the weekly cron, Settings, the banner and
 * **Back up now** use. Each backup is a row in `backups`, which the `BackupDatabase` Workflow fills in.
 */
import { and, desc, eq, min } from "drizzle-orm";
import * as s from "../../db/schema";
import { backupName } from "../../domain/backup";
import { nextBackupAt, OVERDUE_AFTER, STUCK_AFTER } from "../../domain/backupSchedule";
import type { Db } from "../env";
import { isDevelopment } from "../identity";
import { type BackupParams, startBackupWorkflow } from "../workflows/start";
import { backupsSetUp } from "./backup";
import { conflict } from "./errors";

const isRunning = (backup: s.Backup | undefined, now: number) =>
  backup?.status === "running" && now - backup.startedAt < STUCK_AFTER;

const latestBackup = (db: Db) => db.query.backups.findFirst({ orderBy: desc(s.backups.startedAt) });

export async function backupStatus(env: Env, db: Db, now: number) {
  if (!backupsSetUp(env)) return { setUp: false as const };
  const [latest, done, [since]] = await Promise.all([
    latestBackup(db),
    db.query.backups.findFirst({ where: eq(s.backups.status, "done"), orderBy: desc(s.backups.startedAt) }),
    db.select({ at: min(s.households.createdAt) }).from(s.households),
  ]);
  const running = isRunning(latest, now);
  // No cron runs in development, so a backup is never late there.
  const overdue = !isDevelopment(env) && now - (done?.startedAt ?? since?.at ?? now) > OVERDUE_AFTER;
  const problem = running
    ? null
    : latest && latest.status !== "done"
      ? ("failed" as const)
      : overdue
        ? ("overdue" as const)
        : null;
  return {
    setUp: true as const,
    running,
    problem,
    last: done ? { at: done.startedAt, bytes: done.bytes ?? 0, clean: done.clean ?? true } : null,
    nextAt: nextBackupAt(now),
  };
}

/** Starts a backup, or answers the one that's already running. */
export async function requestBackup(env: Env, db: Db, workflow: Workflow<BackupParams>, now: number): Promise<string> {
  if (!backupsSetUp(env)) throw conflict("backups_not_set_up", "Backups aren't set up.");
  const latest = await latestBackup(db);
  if (latest && isRunning(latest, now)) return latest.name;
  const name = backupName(now);
  // Another one in the same minute has the same name, and so the same Workflow instance.
  if (latest?.name === name) return name;
  await db.insert(s.backups).values({ name, startedAt: now }).onConflictDoNothing();
  try {
    return await startBackupWorkflow(workflow, now);
  } catch (error) {
    await backupFailed(db, name, error instanceof Error ? error.message : String(error), now);
    throw error;
  }
}

export async function backupDone(
  db: Db,
  name: string,
  result: { clean: boolean; rows: number; bytes: number },
  now: number,
) {
  await db
    .update(s.backups)
    .set({ status: "done", finishedAt: now, error: null, ...result })
    .where(eq(s.backups.name, name));
}

export async function backupFailed(db: Db, name: string, error: string, now: number) {
  await db
    .update(s.backups)
    .set({ status: "failed", finishedAt: now, error })
    .where(and(eq(s.backups.name, name), eq(s.backups.status, "running")));
}

/** The weekly cron. Without a bucket and key it starts nothing. */
export async function runWeeklyBackup(env: Env, db: Db, workflow: Workflow<BackupParams>, now: number) {
  const backup = backupsSetUp(env) ? await requestBackup(env, db, workflow, now) : null;
  console.log(JSON.stringify({ weeklyBackup: backup }));
}
