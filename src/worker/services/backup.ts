/**
 * Saving the whole database to R2, encrypted (technical design §16). The `BackupDatabase` Workflow calls
 * these one step at a time. D1 writes each page as JSON itself, so the Worker only compresses and encrypts it.
 */
import { is } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import * as schema from "../../db/schema";
import { type BackupManifest, type BackupTable, manifestKey, pageKey, secretsKey } from "../../domain/backup";

/** Totals, which a restore works out again, and rows that only matter for a while or change during a backup. Every other table is backed up. */
export const NOT_BACKED_UP = [
  "account_totals",
  "category_months",
  "plan_months",
  "idempotency_keys",
  "import_usage",
  "backups",
];

/** The most a page holds, whichever comes first. One row is always taken, however long. */
export const PAGE_ROWS = 250;
export const PAGE_CHARACTERS = 200_000;

type KeyValue = string | number;

/** How far a backup has got. Small, since every step stores it. */
export interface BackupProgress {
  startedAt: number;
  /** Each plan's revision at the start. */
  revisions: string;
  /** The tables done so far. The last one may be partly done. */
  tables: BackupTable[];
  /** The primary key the last page ended at, or null when the last table is done. */
  after: KeyValue[] | null;
  done: boolean;
  /** The size of the files so far. */
  bytes: number;
}

interface TableToSave {
  name: string;
  columns: string[];
  key: string[];
}

export const TABLES: TableToSave[] = (Object.values(schema) as unknown[])
  .filter((value) => is(value, SQLiteTable))
  .map((table) => {
    const { name, columns, primaryKeys } = getTableConfig(table);
    const key = primaryKeys[0]?.columns ?? columns.filter((c) => c.primary);
    return { name, columns: columns.map((c) => c.name), key: key.map((c) => c.name) };
  })
  .filter((table) => !NOT_BACKED_UP.includes(table.name));

/** Without a bucket there are none. With one but no key they fail, so that somebody hears about it. */
export const backupsSetUp = (env: Env) => Boolean(env.BACKUPS);

/** The bucket and the public key, which a deployment without backups doesn't have. */
function backupSettings(env: Env) {
  const { BACKUPS: bucket, BACKUP_PUBLIC_KEY: publicKey } = env;
  // "none" is what `npm run deploy` sets when backups are turned down.
  if (!bucket || !publicKey || publicKey === "none")
    throw new Error("Backups aren't set up: there's no bucket or no public key.");
  return { bucket, publicKey };
}

const quoted = (names: string[]) => names.map((n) => `"${n}"`).join(", ");

const REVISIONS = `SELECT json_group_array(json_array(plan_id, revision)) AS revisions
  FROM (SELECT plan_id, max(revision) AS revision FROM plan_revisions GROUP BY plan_id ORDER BY plan_id)`;

export async function startBackup(env: Env, now: number): Promise<BackupProgress> {
  backupSettings(env);
  const row = await env.DB.prepare(REVISIONS).first<{ revisions: string }>();
  return { startedAt: now, revisions: row!.revisions, tables: [], after: null, done: false, bytes: 0 };
}

/** Saves the next page. Doing it again writes the same file again, so a stopped step can be repeated. */
export async function saveNextPage(env: Env, backup: string, progress: BackupProgress): Promise<BackupProgress> {
  const { bucket, publicKey } = backupSettings(env);
  const { after } = progress;
  const earlier = after ? progress.tables.slice(0, -1) : progress.tables;
  const table = TABLES[earlier.length]!;
  const soFar = after ? progress.tables.at(-1)! : { name: table.name, columns: table.columns, rows: 0, pages: 0 };

  const page = await readPage(env.DB, table, after);
  let bytes = 0;
  if (page.rows > 0) {
    const file = await encrypt(await gzip(page.lines), publicKey);
    await bucket.put(pageKey(backup, table.name, soFar.pages + 1), file);
    bytes = file.length;
  }

  const tables = [...earlier, { ...soFar, rows: soFar.rows + page.rows, pages: soFar.pages + (page.rows > 0 ? 1 : 0) }];
  return {
    ...progress,
    tables,
    bytes: progress.bytes + bytes,
    after: page.last,
    done: page.last === null && tables.length === TABLES.length,
  };
}

/** The rows after a primary key as JSON Lines, and the key to carry on from, or null when these are the last. */
async function readPage(db: D1Database, { name, columns, key }: TableToSave, after: KeyValue[] | null) {
  const from = after ? `WHERE (${quoted(key)}) > (${key.map(() => "?").join(", ")})` : "";
  const row = await db
    .prepare(
      `WITH page AS (SELECT * FROM "${name}" ${from} ORDER BY ${quoted(key)} LIMIT ${PAGE_ROWS}),
        written AS (SELECT ${quoted(key)}, json_array(${quoted(columns)}) AS line, json_array(${quoted(key)}) AS row_key FROM page),
        counted AS (SELECT line, row_key, row_number() OVER so_far AS n, sum(length(line)) OVER so_far AS characters
          FROM written WINDOW so_far AS (ORDER BY ${quoted(key)} ROWS UNBOUNDED PRECEDING))
      SELECT group_concat(line, char(10)) AS lines, max(n) AS rows, row_key AS last, (SELECT count(*) FROM page) AS found
        FROM counted WHERE n = 1 OR characters <= ${PAGE_CHARACTERS}`,
    )
    .bind(...(after ?? []))
    .first<{ lines: string | null; rows: number | null; last: string | null; found: number }>();
  const { lines, rows, last, found } = row!;
  if (lines === null || rows === null || last === null) return { lines: "", rows: 0, last: null };
  const more = rows < found || found === PAGE_ROWS;
  return { lines, rows, last: more ? (JSON.parse(last) as KeyValue[]) : null };
}

/**
 * Writes the manifest, which makes the backup complete. When something changed while it was being made,
 * it's only written if `keepChanged`, and marked. Answers whether the backup was kept.
 */
export async function finishBackup(
  env: Env,
  backup: string,
  progress: BackupProgress,
  options: { now: number; keepChanged: boolean },
) {
  const { bucket, publicKey } = backupSettings(env);
  const counts = TABLES.map((t) => `(SELECT count(*) FROM "${t.name}")`).join(", ");
  const [revisions, counted, migrations] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(REVISIONS),
    env.DB.prepare(`SELECT json_array(${counts}) AS counts`),
    env.DB.prepare("SELECT name FROM d1_migrations ORDER BY id"),
  ]);
  const rows = JSON.parse(counted!.results[0]!["counts"] as string) as number[];
  const clean =
    revisions!.results[0]!["revisions"] === progress.revisions && progress.tables.every((t, i) => t.rows === rows[i]);
  if (!clean && !options.keepChanged) return { kept: false, clean };
  const manifest: BackupManifest = {
    format: 1,
    backup,
    startedAt: progress.startedAt,
    finishedAt: options.now,
    clean,
    migrations: migrations!.results.map((m) => m["name"] as string),
    tables: progress.tables,
    notBackedUp: NOT_BACKED_UP,
  };
  // Bank links are encrypted with this key, which nobody has seen: the deploy makes it and Cloudflare never shows it again.
  await bucket.put(
    secretsKey(backup),
    await encrypt(new TextEncoder().encode(JSON.stringify({ TOKEN_ENC_KEY: env.TOKEN_ENC_KEY })), publicKey),
  );
  await bucket.put(manifestKey(backup), JSON.stringify(manifest, null, 2), {
    httpMetadata: { contentType: "application/json" },
  });
  return { kept: true, clean };
}

async function gzip(text: string) {
  return new Uint8Array(
    await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer(),
  );
}

async function encrypt(data: Uint8Array, publicKey: string) {
  // Loaded here, not at the top: it's a quarter of the Worker's code, and every cold start would pay for it.
  const { Encrypter } = await import("age-encryption");
  const encrypter = new Encrypter();
  encrypter.addRecipient(publicKey);
  return encrypter.encrypt(data);
}
