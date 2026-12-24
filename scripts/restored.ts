/** The local copies `npm run backup:restore` makes, and how far `npm run backup:upload` is with one. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { isBackupName } from "../src/domain/backup.ts";
import { NAME, root } from "./cf.ts";

export const restoredFolder = (backup: string) => join(root, ".cloudflare", "restored", backup);

/** The database on Cloudflare that a backup is loaded into. */
export const databaseNameOf = (backup: string) => `${NAME}-${backup.toLowerCase()}`;

/** The backup a database was made for, or null for any other database. */
export function backupOf(database: string): string | null {
  const backup = database.startsWith(`${NAME}-`) ? database.slice(NAME.length + 1).toUpperCase() : "";
  return isBackupName(backup) ? backup : null;
}

const uploadProgress = z.object({
  databaseId: z.string(),
  /** The database has its tables. */
  migrated: z.boolean(),
  /** What the steps were worked out from, so `next` still means the same one. */
  digest: z.string(),
  next: z.number().int(),
  /** The day (UTC) `written` is for: Cloudflare counts rows written by the day. */
  day: z.string(),
  written: z.number().int(),
  /** Everything on Cloudflare was compared with the copy and is the same. */
  checked: z.boolean(),
});
export type UploadProgress = z.infer<typeof uploadProgress>;

const progressFile = (backup: string) => join(restoredFolder(backup), "upload.json");

export function readProgress(backup: string): UploadProgress | null {
  const path = progressFile(backup);
  return existsSync(path) ? uploadProgress.parse(JSON.parse(readFileSync(path, "utf8"))) : null;
}

export const saveProgress = (backup: string, progress: UploadProgress) =>
  writeFileSync(progressFile(backup), JSON.stringify(progress));

/** The key a backup's bank links are encrypted with. */
export const tokenKeyOf = (backup: string) =>
  z
    .object({ TOKEN_ENC_KEY: z.string().min(1) })
    .parse(JSON.parse(readFileSync(join(restoredFolder(backup), "secrets.json"), "utf8"))).TOKEN_ENC_KEY;
