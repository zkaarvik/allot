/**
 * `npm run backup:upload -- <backup>`: loads a backup that `npm run backup:restore` put on this computer into
 * a new database on Cloudflare (technical design §16). `npm run deploy -- --database <name>` then switches
 * Allot to it. The database Allot uses now isn't touched.
 *
 * Cloudflare's free plan allows 100,000 rows written a day, indexes included, and refuses every query past
 * that. So it stops at `--rows-per-day` (85,000 unless given, `none` on the paid plan), and running it again
 * the next day carries on. Sending something twice changes nothing and writes nothing.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { isBackupName } from "../src/domain/backup.ts";
import { isDailyLimit, nextUtcDay } from "../src/worker/dailyLimit.ts";
import { databases, liveDatabaseId, type Read, readCf, root, Stop } from "./cf.ts";
import { databaseFile } from "./restore-backup.ts";
import { databaseNameOf, readProgress, restoredFolder, saveProgress, type UploadProgress } from "./restored.ts";

const ROWS_PER_DAY = 85_000;

/** Bytes in one command: Linux allows 128 KiB in an argument. */
const MOST_BYTES = 90_000;
const MOST_ROWS = 500;
/** Characters of a long text sent at once. One can take 4 bytes, or 2 when it's escaped. */
const PIECE = 20_000;

/** Tables that aren't Allot's own: what D1 keeps, and the pretend bank that only development has. */
const NOT_ALLOTS = new Set(["d1_migrations", "fake_state"]);

const quoted = (name: string) => `"${name}"`;
const bytes = (text: string) => Buffer.byteLength(JSON.stringify(text));

export interface Step {
  table: string;
  /** The request to D1. Its rows are one JSON value, which D1 takes apart. */
  body: { sql: string; params: string[] };
  /** Rows it can write at most, indexes included. */
  most: number;
}

interface Table {
  name: string;
  columns: string[];
  key: string[];
  indexes: number;
  /** Columns that point at another table. */
  points: { column: string; to: string; optional: boolean }[];
}

function tablesOf(db: DatabaseSync): Table[] {
  const all = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name",
    )
    .all() as { name: string }[];
  return all
    .filter((t) => !NOT_ALLOTS.has(t.name))
    .map(({ name }) => {
      const columns = db.prepare('SELECT name, pk, "notnull" AS required FROM pragma_table_info(?)').all(name) as {
        name: string;
        pk: number;
        required: number;
      }[];
      const points = db
        .prepare('SELECT "from" AS "column", "table" AS "to" FROM pragma_foreign_key_list(?)')
        .all(name) as { column: string; to: string }[];
      return {
        name,
        columns: columns.map((c) => c.name),
        key: columns.filter((c) => c.pk > 0).map((c) => c.name),
        indexes: (db.prepare("SELECT count(*) AS n FROM pragma_index_list(?)").get(name) as { n: number }).n,
        points: points.map((p) => ({ ...p, optional: columns.find((c) => c.name === p.column)?.required === 0 })),
      };
    });
}

/**
 * Tables in an order where what a row points at is there already, because D1 always checks. Some point at each
 * other both ways round (plans and accounts), so `later` has the columns to leave empty until both are in.
 */
export function inOrder(tables: Table[]): { table: Table; later: string[] }[] {
  const order: { table: Table; later: string[] }[] = [];
  const left = new Set(tables);
  while (left.size > 0) {
    const names = new Set([...left].map((t) => t.name));
    const waiting = (t: Table) => t.points.filter((p) => names.has(p.to));
    const next =
      [...left].find((t) => waiting(t).length === 0) ?? [...left].find((t) => waiting(t).every((p) => p.optional));
    if (!next) throw new Stop(`Can't work out an order to load ${[...names].join(", ")} in.`);
    order.push({ table: next, later: waiting(next).map((p) => p.column) });
    left.delete(next);
  }
  return order;
}

/** Everything to send, in order. The same copy always gives the same steps. */
export function stepsFor(db: DatabaseSync): Step[] {
  const steps: Step[] = [];
  const last: Step[] = [];
  for (const { table, later } of inOrder(tablesOf(db))) {
    const { name, columns, key } = table;
    const insert = `INSERT INTO ${quoted(name)} (${columns.map(quoted).join(", ")}) SELECT ${columns.map((_, i) => `value ->> ${i}`).join(", ")} FROM json_each(?) WHERE true ON CONFLICT DO NOTHING`;
    const add = (rows: string[]) => {
      if (rows.length > 0)
        steps.push({
          table: name,
          body: { sql: insert, params: [`[${rows.join(",")}]`] },
          most: rows.length * (1 + table.indexes),
        });
    };
    const without = (left: string[]) =>
      `json_array(${columns.map((c) => (later.includes(c) ? "NULL" : left.includes(c) ? "''" : quoted(c))).join(", ")})`;

    let page: string[] = [];
    let size = 0;
    for (const { at, row } of db
      .prepare(`SELECT rowid AS at, ${without([])} AS row FROM ${quoted(name)} ORDER BY rowid`)
      .iterate() as Iterable<{ at: number; row: string }>) {
      const more = bytes(row);
      if (page.length === MOST_ROWS || size + more > MOST_BYTES) {
        add(page);
        page = [];
        size = 0;
      }
      if (more <= MOST_BYTES) {
        page.push(row);
        size += more;
        continue;
      }
      // Too long for one command: the row without its long texts, then each of those a piece at a time.
      const lengths = db.prepare(
        `SELECT ${columns.map((c) => `CASE WHEN typeof(${quoted(c)}) = 'text' THEN length(${quoted(c)}) ELSE 0 END`).join(", ")} FROM ${quoted(name)} WHERE rowid = ?`,
      );
      lengths.setReturnArrays(true);
      const long = (lengths.get(at) as unknown as number[]).flatMap((length, i) =>
        length > PIECE / 10 && !key.includes(columns[i]!) ? [columns[i]!] : [],
      );
      add([
        (db.prepare(`SELECT ${without(long)} AS row FROM ${quoted(name)} WHERE rowid = ?`).get(at) as { row: string })
          .row,
      ]);
      for (const column of long) {
        const { text, id } = db
          .prepare(
            `SELECT ${quoted(column)} AS text, json_array(${key.map(quoted).join(", ")}) AS id FROM ${quoted(name)} WHERE rowid = ?`,
          )
          .get(at) as { text: string; id: string };
        // Split the way SQLite's length() counts, which the check below relies on.
        // oxlint-disable-next-line typescript/no-misused-spread
        const characters = [...text];
        for (let from = 0; from < characters.length; from += PIECE) {
          const piece = JSON.stringify(characters.slice(from, from + PIECE).join(""));
          // The length says whether this piece is in already.
          steps.push({
            table: name,
            body: {
              sql: `${update(table, column, `${quoted(column)} || `)} AND length(${quoted(name)}.${quoted(column)}) = ${from}`,
              params: [`[${withKey(piece, id)}]`],
            },
            most: 1 + table.indexes,
          });
        }
      }
    }
    add(page);

    for (const column of later) {
      const rows = db
        .prepare(
          `SELECT json_array(${[column, ...key].map(quoted).join(", ")}) AS row FROM ${quoted(name)} WHERE ${quoted(column)} IS NOT NULL ORDER BY rowid`,
        )
        .all() as { row: string }[];
      for (let i = 0; i < rows.length; i += MOST_ROWS) {
        const some = rows.slice(i, i + MOST_ROWS).map((r) => r.row);
        last.push({
          table: name,
          body: {
            sql: `${update(table, column)} AND ${quoted(name)}.${quoted(column)} IS NULL`,
            params: [`[${some.join(",")}]`],
          },
          most: some.length * (1 + table.indexes),
        });
      }
    }
  }
  return [...steps, ...last];
}

/** Sets a column from JSON rows of its value and then the row's key. */
const update = ({ name, key }: Table, column: string, before = "") =>
  `UPDATE ${quoted(name)} SET ${quoted(column)} = ${before}(json_each.value ->> 0) FROM json_each(?) WHERE ${key.map((k, i) => `${quoted(name)}.${quoted(k)} = json_each.value ->> ${i + 1}`).join(" AND ")}`;

/** A JSON value put in front of a JSON array. */
const withKey = (value: string, key: string) => `[${value},${key.slice(1)}`;

/** What the upload needs from outside, so tests can stand in for Cloudflare. */
export interface Tools {
  read: Read;
  say: (message: string) => void;
  now: () => number;
  wait: (ms: number) => Promise<unknown>;
  progress: () => UploadProgress | null;
  save: (progress: UploadProgress) => void;
}

interface Answer {
  results: Record<string, unknown>[];
  meta: { rows_written: number };
}

const TRIES = 4;

/** Sends one request to a database. Any of them can be sent again, so a dropped connection is no harm. */
async function query({ read, wait }: Tools, databaseId: string, body: Step["body"] | { sql: string }): Promise<Answer> {
  for (let tried = 1; ; tried++) {
    try {
      const [answer] = read(["d1", "query", databaseId, "--body", JSON.stringify(body)]) as Answer[];
      if (!answer) throw new Stop("D1 didn't answer the query.");
      return answer;
    } catch (error) {
      if (tried === TRIES || isDailyLimit(error)) throw error;
      await wait(1000 * 2 ** tried);
    }
  }
}

const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

/** Answers whether everything is there and checked. False: the day's rows are used up. */
export async function upload(tools: Tools, copy: DatabaseSync, backup: string, limit: number | null): Promise<boolean> {
  const { read, say, now, save } = tools;
  const name = databaseNameOf(backup);
  const live = liveDatabaseId(read);
  const there = databases(read).find((d) => d.name === name);
  if (there && there.uuid === live) throw new Stop(`Allot uses "${name}" already, so there's nothing to upload.`);

  const before = tools.progress();
  const steps = stepsFor(copy);
  const digest = createHash("sha256").update(JSON.stringify(steps)).digest("hex");
  let progress: UploadProgress;
  if (there && before?.databaseId === there.uuid)
    progress = before.digest === digest ? before : { ...before, digest, next: 0, checked: false };
  else {
    // Later days carry on with whatever tables it was made with. The deploy brings them up to date.
    refuseOldCopy(copy);
    const databaseId = there?.uuid ?? (read(["d1", "create", "--name", name]) as { uuid: string }).uuid;
    if (!there) say(`Created the "${name}" database.`);
    progress = {
      databaseId,
      migrated: false,
      digest,
      next: 0,
      day: utcDay(now()),
      written: before?.day === utcDay(now()) ? before.written : 0,
      checked: false,
    };
  }
  save(progress);
  const { databaseId } = progress;
  const id = ["d1", "migrations"];
  if (!progress.migrated) {
    read([...id, "apply", databaseId]);
    if ((read([...id, "list", databaseId]) as unknown[]).length > 0)
      throw new Stop("The new database didn't get its tables. Run this again.");
    progress = { ...progress, migrated: true };
    save(progress);
  }

  try {
    // Rows a YNAB import wrote today count toward the same limit.
    let imported = 0;
    let importedOn = "";
    let shown = Math.floor((progress.next / steps.length) * 10);
    const most = steps.slice(progress.next).reduce((sum, s) => sum + s.most, 0);
    if (most > 0)
      say(
        `Up to ${most.toLocaleString("en-CA")} rows to write, indexes included${limit && most > limit ? `: about ${Math.ceil(most / limit)} days` : ""}.`,
      );
    while (progress.next < steps.length) {
      const step = steps[progress.next]!;
      const day = utcDay(now());
      if (progress.day !== day) progress = { ...progress, day, written: 0 };
      if (live && limit !== null && importedOn !== day) {
        const { results } = await query(tools, live, {
          sql: `SELECT rows_written AS n FROM import_usage WHERE day = '${day}'`,
        });
        imported = Number(results[0]?.["n"] ?? 0);
        importedOn = day;
      }
      if (limit !== null && progress.written + imported + step.most > limit)
        return pause(tools, steps.length, progress.next);
      const { meta } = await query(tools, databaseId, step.body);
      progress = { ...progress, next: progress.next + 1, written: progress.written + meta.rows_written };
      save(progress);
      const tenth = Math.floor((progress.next / steps.length) * 10);
      if (tenth > shown) say(`${tenth * 10}% sent`);
      shown = tenth;
    }
    if (!progress.checked) {
      say("Comparing it with the copy on this computer…");
      const different = await compare(tools, copy, databaseId);
      if (different.length > 0) {
        // Sends everything again next time, which puts back what's missing.
        save({ ...progress, next: 0 });
        throw new Stop(
          `Some rows on Cloudflare aren't the same as here: ${different.join(", ")}. Run this again to send what's missing. If it stops here again, delete the new database, then start over:\n  npx cf d1 delete ${databaseId}`,
        );
      }
      save({ ...progress, checked: true });
    }
  } catch (error) {
    if (isDailyLimit(error)) return pause(tools, steps.length, progress.next);
    throw error;
  }
  say(
    `Every row is on Cloudflare and the same as here. Allot doesn't use it yet. To switch to it:\n  npm run deploy -- --database ${name}`,
  );
  return true;
}

function pause({ say, now }: Tools, steps: number, next: number): false {
  const at = new Date(nextUtcDay(now())).toLocaleString("en-CA", {
    weekday: "long",
    hour: "numeric",
    minute: "2-digit",
  });
  say(
    `${Math.floor((next / steps) * 100)}% is sent, and that's all for today. Run the same command again after ${at} to carry on.`,
  );
  return false;
}

/** The new database gets today's tables, so the copy has to have them too. */
function refuseOldCopy(copy: DatabaseSync) {
  const has = (copy.prepare("SELECT name FROM d1_migrations").all() as { name: string }[]).map((m) => m.name).sort();
  const wants = readdirSync(join(root, "migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  if (has.join() !== wants.join())
    throw new Stop(
      "This copy was restored by another version of Allot. Delete its folder, restore the backup again, then upload it.",
    );
}

/** The tables whose rows aren't the same in both, down to every value. */
async function compare(tools: Tools, copy: DatabaseSync, databaseId: string): Promise<string[]> {
  const different: string[] = [];
  for (const { name, columns } of tablesOf(copy)) {
    const rows = `SELECT rowid AS at, json_array(${columns.map(quoted).join(", ")}) AS row FROM ${quoted(name)}`;
    const here = new Set((copy.prepare(rows).all() as { row: string }[]).map((r) => r.row));
    let same = true;
    let at = 0;
    for (;;) {
      const { results } = await query(tools, databaseId, {
        sql: `${rows} WHERE rowid > ${at} ORDER BY rowid LIMIT ${MOST_ROWS}`,
      });
      for (const r of results as { at: number; row: string }[]) {
        // Each row has its key in it, so no two are alike.
        same = here.delete(r.row) && same;
        at = r.at;
      }
      if (results.length < MOST_ROWS) break;
    }
    if (!same || here.size > 0) different.push(name);
  }
  return different;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "rows-per-day": { type: "string", default: String(ROWS_PER_DAY) } },
  });
  const [backup] = positionals;
  if (!backup || !isBackupName(backup))
    throw new Stop("Say which backup, like this: npm run backup:upload -- 2026-12-27T1100Z");
  const perDay = values["rows-per-day"];
  if (perDay !== "none" && !/^\d+$/.test(perDay))
    throw new Stop("--rows-per-day takes a number, or none on Cloudflare's paid plan.");
  if (perDay !== "none" && Number(perDay) < 10_000) throw new Stop("--rows-per-day has to be at least 10,000.");
  const folder = restoredFolder(backup);
  if (!existsSync(folder))
    throw new Stop(
      `There's no ${relative(root, folder)}. Restore the backup to this computer first:\n  npm run backup:restore -- ${backup} --key <file>`,
    );

  const copy = new DatabaseSync(databaseFile(folder), { readOnly: true });
  try {
    const tools: Tools = {
      read: readCf,
      say: (message) => console.log(message),
      now: Date.now,
      wait,
      progress: () => readProgress(backup),
      save: (progress) => saveProgress(backup, progress),
    };
    await upload(tools, copy, backup, perDay === "none" ? null : Number(perDay));
  } finally {
    copy.close();
  }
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
