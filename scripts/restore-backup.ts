/**
 * `npm run backup:restore`: puts a backup into a new local database (technical design §16).
 *
 *   npm run backup:restore                              lists the backups
 *   npm run backup:restore -- <backup> --key <file>     restores one, with the file holding the private key
 *
 * `--local` uses the backups made by the dev server, and its key. The result goes in its own folder under
 * .cloudflare/restored, so the everyday dev data and production aren't touched.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import { Decrypter } from "age-encryption";
import { drizzle } from "drizzle-orm/d1";
import {
  BACKUP_BUCKET,
  BACKUP_FOLDER,
  backupManifest,
  type BackupManifest,
  isBackupName,
  manifestKey,
  pageKey,
  secretsKey,
} from "../src/domain/backup.ts";
import { DEV_KEY_FILE } from "./backupKey.ts";
import { root, Stop } from "./cf.ts";
import { restoredFolder } from "./restored.ts";

const LOCAL_D1_ID = "00000000-0000-4000-8000-000000000000";
const MIGRATIONS = join(root, "migrations");

/** Files downloaded at once. */
const DOWNLOADS = 6;

/** Reads one file of a backup from R2, by its key. */
export type ReadFile = (key: string) => Promise<Uint8Array>;

/** The private key in a file made by age-keygen: the line that isn't a comment. */
export function privateKeyIn(text: string): string {
  const key = text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("AGE-SECRET-KEY-"));
  if (!key) throw new Stop("That file has no age private key: a line starting with AGE-SECRET-KEY-.");
  return key;
}

export async function readManifest(read: ReadFile, backup: string): Promise<BackupManifest> {
  let file: Uint8Array;
  try {
    file = await read(manifestKey(backup));
  } catch (error) {
    throw new Stop(
      `Couldn't read ${backup}'s manifest. Either there's no such backup or it never finished.\n\n${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const manifest = backupManifest.safeParse(JSON.parse(new TextDecoder().decode(file)));
  if (!manifest.success) throw new Stop(`${backup} was made in a format this version of Allot can't read.`);
  return manifest.data;
}

/** Loads a backup's rows into a database that has its tables and nothing in them, and checks that it's all there. */
export async function loadBackup(
  db: DatabaseSync,
  manifest: BackupManifest,
  read: ReadFile,
  privateKey: string,
): Promise<void> {
  checkTables(db, manifest);
  const files = manifest.tables.flatMap((table) =>
    Array.from({ length: table.pages }, (_, i) => ({ table, key: pageKey(manifest.backup, table.name, i + 1) })),
  );

  // Tables point at each other both ways round, so what they point at is checked once everything is in.
  db.exec("PRAGMA foreign_keys = OFF; BEGIN");
  try {
    let next = 0;
    const work = async () => {
      for (let file = files[next++]; file; file = files[next++]) {
        const rows = await openPage(await read(file.key), privateKey, file.key);
        const { name, columns } = file.table;
        const insert = db.prepare(
          `INSERT INTO "${name}" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
        );
        for (const row of rows) insert.run(...row);
      }
    };
    await Promise.all(Array.from({ length: DOWNLOADS }, work));

    for (const { name, rows } of manifest.tables) {
      const { found } = db.prepare(`SELECT count(*) AS found FROM "${name}"`).get() as { found: number };
      if (found !== rows) throw new Stop(`${name} should have ${rows} rows, but ${found} came back.`);
    }
    const missing = db.prepare("PRAGMA foreign_key_check").all() as { table: string; parent: string }[];
    if (missing.length > 0) {
      const pairs = [...new Set(missing.map((m) => `${m.table} to ${m.parent}`))].join(", ");
      const why = manifest.clean
        ? ""
        : " Something changed while this backup was made, so an earlier one may be better.";
      throw new Stop(`${missing.length} rows point at rows that aren't in the backup (${pairs}).${why}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Every table in the database is either in the backup or left out of it on purpose, with the columns it had. */
function checkTables(db: DatabaseSync, manifest: BackupManifest) {
  const known = new Set([...manifest.tables.map((t) => t.name), ...manifest.notBackedUp, "d1_migrations"]);
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'",
    )
    .all() as { name: string }[];
  const unknown = tables.filter((t) => !known.has(t.name));
  if (unknown.length > 0)
    throw new Stop(`The backup doesn't say anything about: ${unknown.map((t) => t.name).join(", ")}.`);
  for (const { name, columns } of manifest.tables) {
    const has = (db.prepare("SELECT name FROM pragma_table_info(?)").all(name) as { name: string }[]).map(
      (c) => c.name,
    );
    if (has.toSorted().join() !== columns.toSorted().join())
      throw new Stop(`${name} has different columns in the backup than its migrations give it.`);
  }
}

async function open(file: Uint8Array, privateKey: string, key: string): Promise<Uint8Array> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(privateKey);
  try {
    return await decrypter.decrypt(file);
  } catch (error) {
    throw new Stop(`Couldn't decrypt ${key}. Either it's the wrong private key or the file is damaged.`, {
      cause: error,
    });
  }
}

async function openPage(file: Uint8Array, privateKey: string, key: string): Promise<SQLInputValue[][]> {
  return gunzipSync(await open(file, privateKey, key))
    .toString("utf8")
    .split("\n")
    .map((line) => JSON.parse(line) as SQLInputValue[]);
}

/** The secrets the backup was made with, as JSON. */
export async function readSecrets(read: ReadFile, backup: string, privateKey: string): Promise<string> {
  return new TextDecoder().decode(await open(await read(secretsKey(backup)), privateKey, secretsKey(backup)));
}

/** Works out every plan's stored totals, with the Worker's own code. */
export async function rebuildTotals(db: DatabaseSync): Promise<void> {
  // Vite loads it because the Worker's imports leave out file extensions, which Node needs.
  const { runnerImport } = await import("vite");
  const load = async <T>(path: string) =>
    (await runnerImport<T>(join(root, path), { configFile: false, root, logLevel: "error" })).module;
  const { rebuildStatements } = await load<{
    rebuildStatements: (db: unknown, planId: string, month: string) => Promise<unknown[]>;
  }>("src/worker/services/totals.ts");
  const { todayIn } = await load<{ todayIn: (timeZone: string, now: number) => string }>("src/domain/months.ts");

  const d1 = drizzle(asD1(db) as Parameters<typeof drizzle>[0]);
  const plans = db
    .prepare("SELECT plans.id, time_zone FROM plans JOIN households ON households.id = household_id")
    .all() as { id: string; time_zone: string }[];
  for (const plan of plans) {
    const month = todayIn(plan.time_zone, Date.now()).slice(0, 7);
    const statements = await rebuildStatements(d1, plan.id, month);
    if (statements.length > 0) await d1.batch(statements as unknown as Parameters<typeof d1.batch>[0]);
    if ((await rebuildStatements(d1, plan.id, month)).length > 0)
      throw new Stop("The totals didn't come out the same twice, so don't rely on this copy.");
  }
}

/** As much of D1's interface as Drizzle uses, over a local SQLite file. */
function asD1(db: DatabaseSync) {
  const statement = (query: string, values: SQLInputValue[] = []) => {
    const all = () => ({ success: true, meta: {}, results: db.prepare(query).all(...values) });
    return {
      bind: (...bound: SQLInputValue[]) => statement(query, bound),
      all: async () => all(),
      run: async () => all(),
      raw: async () => {
        const prepared = db.prepare(query);
        prepared.setReturnArrays(true);
        return prepared.all(...values);
      },
      now: all,
    };
  };
  return {
    prepare: (query: string) => statement(query),
    batch: async (statements: ReturnType<typeof statement>[]) => {
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => s.now());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

const cf = join(root, "node_modules", ".bin", "cf");

/** Never the deployed database, whatever the shell has set. */
function localEnv() {
  const env: NodeJS.ProcessEnv = { ...process.env, CI: "1" };
  delete env["ALLOT_D1_DATABASE_ID"];
  return env;
}

/** Where the backups are: production's R2, or the dev server's. */
const source = (local: boolean) => [
  "--bucket-name",
  BACKUP_BUCKET,
  ...(local ? ["--local", ...(process.env["ALLOT_STATE"] ? ["--persist-to", process.env["ALLOT_STATE"]] : [])] : []),
];

const fromR2 =
  (local: boolean): ReadFile =>
  (key) =>
    new Promise((resolve, reject) => {
      const child = spawn(cf, ["r2", "objects", "get", key, ...source(local)], {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
      child.on("error", reject);
      child.on("close", (code) =>
        code === 0
          ? resolve(Buffer.concat(out))
          : reject(new Error(`cf couldn't download ${key}.\n${Buffer.concat(err).toString()}`)),
      );
    });

/** Brings a local database up to the migrations in a folder, and gives its file. */
function migrate(state: string, folder: string): string {
  const done = spawnSync(
    cf,
    ["d1", "migrations", "apply", LOCAL_D1_ID, "--local", "--persist-to", state, "--dir", folder],
    { cwd: root, env: localEnv(), encoding: "utf8" },
  );
  if (done.status !== 0) throw new Stop(`The migrations didn't apply.\n${done.stdout}${done.stderr}`);
  return databaseFile(state);
}

/** The one database in a folder of local state. */
export function databaseFile(state: string): string {
  const databases = join(state, "v3", "d1", "miniflare-D1DatabaseObject");
  const files = readdirSync(databases).filter((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite");
  if (files.length !== 1) throw new Stop(`Expected one database in ${databases}, but found ${files.length}.`);
  return join(databases, files[0]!);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { key: { type: "string" }, local: { type: "boolean", default: false } },
  });
  const [backup] = positionals;
  if (!backup) return list(values.local);
  if (!isBackupName(backup))
    throw new Stop("A backup's name looks like 2026-12-27T1100Z. Run this without one to list them.");
  const keyFile = values.key ?? (values.local ? DEV_KEY_FILE : null);
  if (!keyFile) throw new Stop("Add --key and the file that holds the backups' private key.");
  if (!existsSync(keyFile)) throw new Stop(`There's no file at ${keyFile}.`);
  const privateKey = privateKeyIn(readFileSync(keyFile, "utf8"));
  const state = restoredFolder(backup);
  if (existsSync(state))
    throw new Stop(`${relative(root, state)} is already there. Delete that folder to restore the backup again.`);

  const read = fromR2(values.local);
  const manifest = await readManifest(read, backup);
  const gone = manifest.migrations.filter((name) => !existsSync(join(MIGRATIONS, name)));
  if (gone.length > 0)
    throw new Stop(
      `The backup was made with migrations this version of Allot doesn't have: ${gone.join(", ")}. Check out the version it was made with, then try again.`,
    );
  if (!manifest.clean)
    console.log("Something changed while this backup was made, so a few rows may not match each other.");

  // The tables as they were when it was made, then its rows, then any migrations since.
  const migrations = mkdtempSync(join(tmpdir(), "allot-restore-"));
  mkdirSync(state, { recursive: true });
  try {
    for (const name of manifest.migrations) copyFileSync(join(MIGRATIONS, name), join(migrations, name));
    const path = migrate(state, migrations);
    const pages = manifest.tables.reduce((sum, t) => sum + t.pages, 0);
    console.log(`Downloading ${pages} files…`);
    const loading = new DatabaseSync(path);
    try {
      await loadBackup(loading, manifest, read, privateKey);
    } finally {
      loading.close();
    }
    writeFileSync(join(state, "secrets.json"), await readSecrets(read, backup, privateKey), { mode: 0o600 });
    migrate(state, MIGRATIONS);
    const db = new DatabaseSync(path);
    try {
      await rebuildTotals(db);
      report(db, manifest);
    } finally {
      db.close();
    }
  } catch (error) {
    // Half a copy could be mistaken for a whole one.
    rmSync(state, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(migrations, { recursive: true, force: true });
  }
  console.log(
    `The key its bank links are encrypted with (TOKEN_ENC_KEY) is in ${relative(root, join(state, "secrets.json"))}.`,
  );
  console.log(`\nTo open it: ALLOT_STATE=${relative(root, state)} npx vite --port 5184 --bypass-lock`);
  if (!values.local) console.log(`To load it back onto Cloudflare: npm run backup:upload -- ${backup}`);
}

function report(db: DatabaseSync, manifest: BackupManifest) {
  const rows = manifest.tables.reduce((sum, t) => sum + t.rows, 0);
  console.log(
    `Restored ${rows.toLocaleString("en-CA")} rows from the backup of ${new Date(manifest.startedAt).toLocaleString("en-CA", { dateStyle: "long", timeStyle: "short", hour12: false })}. The row counts match, nothing points at a missing row, and the totals are worked out.`,
  );
  const plans = db
    .prepare(
      "SELECT name, (SELECT count(*) FROM transactions WHERE plan_id = plans.id AND deleted_at IS NULL) AS transactions, EXISTS (SELECT 1 FROM ynab_uploads WHERE plan_id = plans.id) AS unfinished FROM plans ORDER BY name",
    )
    .all() as { name: string; transactions: number; unfinished: number }[];
  for (const plan of plans) {
    console.log(
      `  ${plan.name}: ${plan.transactions.toLocaleString("en-CA")} transactions${plan.unfinished ? ", in the middle of a YNAB import, which has to be started over" : ""}`,
    );
  }
}

function list(local: boolean) {
  const done = spawnSync(
    cf,
    ["r2", "objects", "list", "--prefix", BACKUP_FOLDER, "--delimiter", "/", "--per-page", "1000", ...source(local)],
    { cwd: root, encoding: "utf8" },
  );
  if (done.status !== 0) throw new Stop(`Couldn't list the backups.\n${done.stderr}`);
  const names = [...new Set(`${done.stdout}${done.stderr}`.match(/\d{4}-\d{2}-\d{2}T\d{4}Z/g))].sort().reverse();
  console.log(
    names.length > 0 ? `Backups, newest first:\n${names.map((n) => `  ${n}`).join("\n")}` : "There are no backups yet.",
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    console.error(`\n${error.message}`);
    process.exitCode = 1;
  }
}
