/**
 * What a backup looks like in R2, shared by the Worker that writes it (`worker/services/backup.ts`) and
 * the command that restores it (`scripts/restore-backup.ts`). Technical design §16.
 */
import { z } from "zod";

/** The bucket's name, as in cloudflare.config.ts. */
export const BACKUP_BUCKET = "allot-backups";

/** Every backup is a folder in here. */
export const BACKUP_FOLDER = "backups/";

const table = z.object({
  name: z.string(),
  /** Each row is saved as an array of values in this order. */
  columns: z.array(z.string()),
  rows: z.number().int(),
  pages: z.number().int(),
});
export type BackupTable = z.infer<typeof table>;

/** Written last, so a backup without one didn't finish. Not encrypted: nothing in it says who or how much. */
export const backupManifest = z.object({
  format: z.literal(1),
  backup: z.string(),
  startedAt: z.number(),
  finishedAt: z.number(),
  /** Whether nothing changed while the backup was made. */
  clean: z.boolean(),
  /** The migrations the database had, oldest first. */
  migrations: z.array(z.string()),
  tables: z.array(table),
  /** Tables left out on purpose. */
  notBackedUp: z.array(z.string()),
});
export type BackupManifest = z.infer<typeof backupManifest>;

/** A backup's name, from when it started: `2026-12-27T1100Z`. */
export const backupName = (startedAt: number) => `${new Date(startedAt).toISOString().slice(0, 16).replace(":", "")}Z`;

export const isBackupName = (name: string) => /^\d{4}-\d{2}-\d{2}T\d{4}Z$/.test(name);

export const manifestKey = (backup: string) => `${BACKUP_FOLDER}${backup}/manifest.json`;

/** What a restored Allot needs besides its rows, as JSON encrypted with age. */
export const secretsKey = (backup: string) => `${BACKUP_FOLDER}${backup}/secrets.json.age`;

/** One page of a table, counted from 1: gzipped JSON Lines, encrypted with age. */
export const pageKey = (backup: string, name: string, page: number) =>
  `${BACKUP_FOLDER}${backup}/${name}-${page}.jsonl.gz.age`;
