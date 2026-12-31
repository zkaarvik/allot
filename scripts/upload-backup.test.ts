import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Stop } from "./cf";
import type { UploadProgress } from "./restored";
import { inOrder, stepsFor, type Tools, upload } from "./upload-backup";

const BACKUP = "2026-12-27T1100Z";
const NAME = "allot-2026-12-27t1100z";
const NOON = Date.UTC(2026, 11, 28, 12);
const DAY = 24 * 60 * 60 * 1000;
const FILES = readdirSync("migrations")
  .filter((f) => f.endsWith(".sql"))
  .sort();

/** Checks what rows point at on every statement, as D1 does. */
function emptyDatabase() {
  const db = new DatabaseSync(":memory:");
  for (const file of FILES) db.exec(readFileSync(join("migrations", file), "utf8"));
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

const LONG = `{"rows":["${'é"\\\\🍎'.repeat(30_000)}"]}`;

/** A made-up plan whose tables point at each other both ways, with a row too long to send at once. */
function restoredCopy(transactions = 1200) {
  const db = emptyDatabase();
  db.exec(`PRAGMA foreign_keys = OFF;
    CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE fake_state (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
    INSERT INTO fake_state VALUES ('a', 'b');
    INSERT INTO households (id, name) VALUES ('h', 'Test household');
    INSERT INTO users (id, household_id, email, name, default_plan_id) VALUES ('u', 'h', 'sam@allot.test', 'Sam', 'p');
    INSERT INTO plans (id, household_id, name, person_name, settlement_account_id) VALUES ('p', 'h', 'Sam''s plan', 'Sam', 'chq'), ('q', 'h', 'Riley''s plan', 'Riley', NULL);
    INSERT INTO accounts (id, plan_id, name, kind, on_budget) VALUES ('chq', 'p', 'Chequing', 'chequing', 1);
    INSERT INTO category_groups (id, plan_id, name) VALUES ('g', 'p', 'Everyday');
    INSERT INTO categories (id, plan_id, group_id, name, role) VALUES ('groc', 'p', 'g', 'Groceries', 'spending');`);
  for (const file of FILES) db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(file);
  const transaction = db.prepare(
    "INSERT INTO transactions (id, plan_id, account_id, date, amount, memo) VALUES (?, 'p', 'chq', '2026-10-05', ?, ?)",
  );
  const line = db.prepare(
    "INSERT INTO transaction_lines (id, transaction_id, plan_id, category_id, amount, month) VALUES (?, ?, 'p', 'groc', ?, '2026-10')",
  );
  for (let i = 0; i < transactions; i++) {
    transaction.run(`t${i}`, -i, i % 2 ? null : 'Two\nlines, "quoted" 🍎');
    line.run(`l${i}`, `t${i}`, -i);
  }
  db.prepare(
    "INSERT INTO activity_log (id, household_id, plan_id, at, action, summary, undo) VALUES ('a', 'h', 'p', 1, 'import', 'A big change', ?)",
  ).run(LONG);
  return db;
}

interface Has {
  /** The Worker's database, and the rows an import wrote to it today. */
  live?: { id: string; imported?: number };
  /** Runs before each request; may throw in its place. */
  before?: (request: number) => void;
}

/** A made-up account whose databases are real SQLite ones. */
function account({ live, before }: Has = {}) {
  const made: DatabaseSync[] = [];
  const said: string[] = [];
  const state = { now: NOON, progress: null as UploadProgress | null, requests: 0, longest: 0, written: 0 };
  const tools: Tools = {
    read(args) {
      const command = args.join(" ");
      if (command === "workers list") return live ? [{ name: "allot" }] : [];
      if (command.startsWith("workers deployments list"))
        return { deployments: [{ created_on: "2026-12-22", versions: [{ version_id: "v" }] }] };
      if (command.startsWith("workers versions get v"))
        return { bindings: [{ type: "d1", name: "DB", database_id: live?.id }] };
      if (command.startsWith("d1 list"))
        return [{ name: "allot", uuid: "live" }, ...made.map(() => ({ name: NAME, uuid: "new" }))];
      if (command === `d1 create --name ${NAME}`) {
        const db = new DatabaseSync(":memory:");
        made.push(db);
        return { uuid: "new" };
      }
      if (command === "d1 migrations apply new") {
        if (made[0]!.prepare("SELECT 1 FROM sqlite_master WHERE name = 'plans'").get()) return [];
        for (const file of FILES) made[0]!.exec(readFileSync(join("migrations", file), "utf8"));
        made[0]!.exec("PRAGMA foreign_keys = ON");
        return [];
      }
      if (command === "d1 migrations list new") return [];
      if (args[0] === "d1" && args[1] === "query") {
        const { sql, params = [] } = JSON.parse(args.at(-1)!) as { sql: string; params?: string[] };
        if (args[2] === "live")
          return [{ results: live?.imported ? [{ n: live.imported }] : [], meta: { rows_written: 0 } }];
        before?.(++state.requests);
        state.longest = Math.max(state.longest, Buffer.byteLength(args.at(-1)!));
        if (sql.startsWith("SELECT"))
          return [{ results: made[0]!.prepare(sql).all(...params), meta: { rows_written: 0 } }];
        const written = Number(made[0]!.prepare(sql).run(...params).changes) * 2;
        state.written += written;
        return [{ results: [], meta: { rows_written: written } }];
      }
      throw new Error(`Unexpected: cf ${command}`);
    },
    say: (message) => said.push(message),
    now: () => state.now,
    wait: async () => undefined,
    progress: () => state.progress,
    save: (progress) => void (state.progress = structuredClone(progress)),
  };
  return { tools, state, said, database: () => made[0]!, made };
}

const rowsOf = (db: DatabaseSync, table: string) =>
  db
    .prepare(`SELECT * FROM "${table}"`)
    .all()
    .map((r) => JSON.stringify(r))
    .sort();

describe("uploading a backup", () => {
  it("brings every row across, long ones and tables that point at each other included", async () => {
    const copy = restoredCopy();
    const { tools, state, said, database } = account();
    expect(await upload(tools, copy, BACKUP, null)).toBe(true);
    for (const table of [
      "households",
      "users",
      "plans",
      "accounts",
      "categories",
      "transactions",
      "transaction_lines",
      "activity_log",
    ])
      expect(rowsOf(database(), table), table).toEqual(rowsOf(copy, table));
    expect(database().prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(state.longest).toBeLessThan(128 * 1024);
    expect(state.progress).toMatchObject({ checked: true });
    expect(said.at(-1)).toContain(`npm run deploy -- --database ${NAME}`);
  });

  it("stops before the day's rows run out, and carries on the next day", async () => {
    const copy = restoredCopy(4000);
    const { tools, state, said, made } = account({ live: { id: "live", imported: 5_000 } });
    const days: number[] = [];
    for (let done = false; !done; state.now += DAY) {
      const before = state.written;
      done = await upload(tools, copy, BACKUP, 20_000);
      days.push(state.written - before);
      expect(days.length).toBeLessThan(10);
    }
    expect(days.length).toBeGreaterThan(1);
    expect(Math.max(...days)).toBeLessThanOrEqual(15_000);
    expect(said.join("\n")).toContain("that's all for today");
    expect(made).toHaveLength(1);
  });

  it("doesn't write more when it's run again the same day", async () => {
    const copy = restoredCopy(4000);
    const { tools, state } = account();
    await upload(tools, copy, BACKUP, 10_000);
    const written = state.written;
    expect(await upload(tools, copy, BACKUP, 10_000)).toBe(false);
    expect(state.written).toBe(written);
  });

  it("carries on after stopping anywhere, even without its notes on how far it was", async () => {
    const copy = restoredCopy();
    let stopAt = 0;
    const { tools, state, database } = account({
      before: (request) => {
        if (request === stopAt) throw new RangeError("The computer went to sleep");
      },
    });
    const flaky: Tools = { ...tools, wait: async () => Promise.reject(new Stop("stopped")) };
    let runs = 0;
    for (let done = false; !done;) {
      expect(++runs).toBeLessThan(100);
      // Gets a little further each time, and twice forgets how far it was. After 13 it has stopped often enough,
      // both while sending and while comparing: each stop starts the comparison again, which is slow.
      stopAt = runs > 13 ? 0 : state.requests + 2 + runs;
      if (runs === 5 || runs === 12) state.progress = null;
      try {
        done = await upload(flaky, copy, BACKUP, null);
      } catch (error) {
        expect((error as Error).message).toBe("stopped");
      }
    }
    expect(runs).toBeGreaterThan(12);
    expect(rowsOf(database(), "activity_log")).toEqual(rowsOf(copy, "activity_log"));
    expect(rowsOf(database(), "plans")).toEqual(rowsOf(copy, "plans"));
  });

  it("tries again when a request fails, and waits for tomorrow when Cloudflare's limit is reached", async () => {
    const copy = restoredCopy(10);
    const flaky = account({
      before: (request) => {
        if (request === 2) throw new Stop("fetch failed");
      },
    });
    expect(await upload(flaky.tools, copy, BACKUP, null)).toBe(true);

    const full = account({
      before: (request) => {
        if (request >= 3) throw new Stop("D1_ERROR: You have exceeded D1's free tier daily limit");
      },
    });
    expect(await upload(full.tools, copy, BACKUP, null)).toBe(false);
    expect(full.state.requests).toBe(3);
  });

  it("says which tables aren't the same, and puts back what's missing the next time", async () => {
    const copy = restoredCopy(10);
    const { tools, state, database } = account();
    let spoiled = false;
    const spoil: Tools = {
      ...tools,
      say: (message) => {
        if (!message.startsWith("Comparing") || spoiled) return;
        spoiled = true;
        database().exec("DELETE FROM transaction_lines WHERE id = 'l3'");
      },
    };
    await expect(upload(spoil, copy, BACKUP, null)).rejects.toThrow("transaction_lines");
    expect(state.progress).toMatchObject({ checked: false, next: 0 });
    expect(await upload(spoil, copy, BACKUP, null)).toBe(true);
  });

  it("refuses the database Allot uses, and a copy from another version", async () => {
    const used = account({ live: { id: "new" } });
    used.tools.read(["d1", "create", "--name", NAME]);
    await expect(upload(used.tools, restoredCopy(1), BACKUP, null)).rejects.toThrow("already");

    const old = restoredCopy(1);
    old.exec("DELETE FROM d1_migrations WHERE id = 1");
    const { tools, made } = account();
    await expect(upload(tools, old, BACKUP, null)).rejects.toThrow("another version");
    expect(made).toEqual([]);
  });

  it("gives the same steps each time, and won't load tables that can't be put in order", () => {
    const copy = restoredCopy();
    expect(stepsFor(copy)).toEqual(stepsFor(copy));
    const table = (name: string, to: string) => ({
      name,
      columns: ["id"],
      key: ["id"],
      indexes: 1,
      points: [{ column: "x", to, optional: false }],
    });
    expect(() => inOrder([table("a", "b"), table("b", "a")])).toThrow("Can't work out an order");
  });
});
