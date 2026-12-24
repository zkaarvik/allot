import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import * as age from "age-encryption";
import { beforeAll, describe, expect, it } from "vitest";
import { type BackupManifest, manifestKey, pageKey, secretsKey } from "../src/domain/backup";
import { loadBackup, privateKeyIn, readManifest, readSecrets, rebuildTotals } from "./restore-backup";

const BACKUP = "2026-12-27T1100Z";
const TOTALS = ["account_totals", "category_months", "plan_months"];

let privateKey: string;
let publicKey: string;
beforeAll(async () => {
  privateKey = await age.generateIdentity();
  publicKey = await age.identityToRecipient(privateKey);
});

function emptyDatabase() {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(join("migrations", file), "utf8"));
  return db;
}

/** A made-up plan: $1,000.00 of income in October, $200.00 assigned to Groceries and $42.17 spent. */
function household() {
  const db = emptyDatabase();
  db.exec(`PRAGMA foreign_keys = OFF;
    INSERT INTO households (id, name) VALUES ('h', 'Test household');
    INSERT INTO users (id, household_id, email, name, default_plan_id) VALUES ('u', 'h', 'sam@allot.test', 'Sam', 'p');
    INSERT INTO plans (id, household_id, name, person_name, settlement_account_id) VALUES ('p', 'h', 'Sam''s plan', 'Sam', 'chq');
    INSERT INTO accounts (id, plan_id, name, kind, on_budget) VALUES ('chq', 'p', 'Chequing', 'chequing', 1);
    INSERT INTO category_groups (id, plan_id, name) VALUES ('g', 'p', 'Everyday');
    INSERT INTO categories (id, plan_id, group_id, name, role) VALUES ('inc', 'p', 'g', 'Income', 'income'), ('groc', 'p', 'g', 'Groceries', 'spending');
    INSERT INTO assignments (plan_id, month, category_id, amount) VALUES ('p', '2026-10', 'groc', 20000);
    INSERT INTO transactions (id, plan_id, account_id, date, amount, memo) VALUES ('t1', 'p', 'chq', '2026-10-01', 100000, NULL), ('t2', 'p', 'chq', '2026-10-05', -4217, 'Two
lines');
    INSERT INTO transaction_lines (id, transaction_id, plan_id, category_id, amount, month) VALUES ('l1', 't1', 'p', 'inc', 100000, '2026-10'), ('l2', 't2', 'p', 'groc', -4217, '2026-10');`);
  return db;
}

/** The files a backup of this database has, a row a page. */
async function filesOf(db: DatabaseSync) {
  const files = new Map<string, Uint8Array>();
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
    (t) => t.name,
  );
  const tables: BackupManifest["tables"] = [];
  for (const name of names.filter((n) => !TOTALS.includes(n))) {
    const rows = db.prepare(`SELECT * FROM "${name}"`).all();
    for (const [i, row] of rows.entries()) {
      const encrypter = new age.Encrypter();
      encrypter.addRecipient(publicKey);
      files.set(pageKey(BACKUP, name, i + 1), await encrypter.encrypt(gzipSync(JSON.stringify(Object.values(row)))));
    }
    const columns = (db.prepare("SELECT name FROM pragma_table_info(?)").all(name) as { name: string }[]).map(
      (c) => c.name,
    );
    tables.push({ name, columns, rows: rows.length, pages: rows.length });
  }
  const manifest: BackupManifest = {
    format: 1,
    backup: BACKUP,
    startedAt: 0,
    finishedAt: 1,
    clean: true,
    migrations: [],
    tables,
    notBackedUp: TOTALS,
  };
  files.set(manifestKey(BACKUP), new TextEncoder().encode(JSON.stringify(manifest)));
  const read = async (key: string) => files.get(key) ?? Promise.reject(new Error(`No ${key}`));
  return { files, manifest, read };
}

describe("restoring a backup", () => {
  it("brings back every row and works out the totals", async () => {
    const original = household();
    const { read } = await filesOf(original);
    const restored = emptyDatabase();
    const manifest = await readManifest(read, BACKUP);
    await loadBackup(restored, manifest, read, privateKey);
    for (const { name } of manifest.tables) {
      // Files load side by side, so rows can go in in any order.
      const rows = (db: DatabaseSync) =>
        db
          .prepare(`SELECT * FROM "${name}"`)
          .all()
          .map((r) => JSON.stringify(r))
          .sort();
      expect(rows(restored), name).toEqual(rows(original));
    }

    await rebuildTotals(restored);
    expect(restored.prepare("SELECT balance FROM account_totals WHERE account_id = 'chq'").get()).toEqual({
      balance: 95783,
    });
    expect(
      restored
        .prepare(
          "SELECT assigned, activity, available FROM category_months WHERE category_id = 'groc' AND month = '2026-10'",
        )
        .get(),
    ).toEqual({ assigned: 20000, activity: -4217, available: 15783 });
  });

  it("refuses a backup that's short of rows, and leaves nothing behind", async () => {
    const { manifest, read } = await filesOf(household());
    manifest.tables.find((t) => t.name === "transactions")!.rows = 3;
    const db = emptyDatabase();
    await expect(loadBackup(db, manifest, read, privateKey)).rejects.toThrow(
      "transactions should have 3 rows, but 2 came back.",
    );
    expect(db.prepare("SELECT count(*) AS n FROM transactions").get()).toEqual({ n: 0 });
  });

  it("refuses rows that point at missing ones", async () => {
    const original = household();
    original.exec("DELETE FROM accounts");
    const { manifest, read } = await filesOf(original);
    await expect(loadBackup(emptyDatabase(), manifest, read, privateKey)).rejects.toThrow("transactions to accounts");
  });

  it("refuses a backup that says nothing about a table", async () => {
    const { manifest, read } = await filesOf(household());
    manifest.tables = manifest.tables.filter((t) => t.name !== "payees");
    await expect(loadBackup(emptyDatabase(), manifest, read, privateKey)).rejects.toThrow(
      "doesn't say anything about: payees",
    );
  });

  it("says when the key is wrong, or the backup never finished", async () => {
    const { files, manifest, read } = await filesOf(household());
    await expect(loadBackup(emptyDatabase(), manifest, read, await age.generateIdentity())).rejects.toThrow(
      "wrong private key",
    );
    files.delete(manifestKey(BACKUP));
    await expect(readManifest(read, BACKUP)).rejects.toThrow("never finished");
  });

  it("brings back the key for bank links", async () => {
    const encrypter = new age.Encrypter();
    encrypter.addRecipient(publicKey);
    const file = await encrypter.encrypt('{"TOKEN_ENC_KEY":"made up"}');
    const read = async (key: string) => (key === secretsKey(BACKUP) ? file : Promise.reject(new Error(key)));
    expect(JSON.parse(await readSecrets(read, BACKUP, privateKey))).toEqual({ TOKEN_ENC_KEY: "made up" });
  });

  it("finds the private key in age-keygen's file", () => {
    expect(privateKeyIn(`# created: 2026-12-22\n# public key: ${publicKey}\n${privateKey}\n`)).toBe(privateKey);
    expect(() => privateKeyIn(publicKey)).toThrow("no age private key");
  });
});
