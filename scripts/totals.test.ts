import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { type Read, Stop } from "./cf";
import { updateTotals } from "./totals";

/**
 * A made-up plan as the version before stored it: $1,000.00 came in and $200.00 went to a tracking account with no
 * category, which it didn't count. $50.00 went to a card, which never needs one.
 */
function database() {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(join("migrations", file), "utf8"));
  db.exec(`PRAGMA foreign_keys = OFF;
    INSERT INTO households (id, name) VALUES ('h', 'Test household');
    INSERT INTO plans (id, household_id, name, person_name) VALUES ('p', 'h', 'Sam''s plan', 'Sam'), ('q', 'h', 'Riley''s plan', 'Riley');
    INSERT INTO accounts (id, plan_id, name, kind, on_budget) VALUES ('chq', 'p', 'Chequing', 'chequing', 1), ('visa', 'p', 'Visa', 'credit_card', 1), ('tfsa', 'p', 'TFSA', 'investment', 0);
    INSERT INTO account_totals (account_id, balance, cleared_balance, to_approve) VALUES ('chq', 75000, 0, 0), ('visa', 5000, 0, 0), ('tfsa', 20000, 0, 0);
    INSERT INTO category_groups (id, plan_id, name) VALUES ('g', 'p', 'Everyday');
    INSERT INTO categories (id, plan_id, group_id, name, role) VALUES ('inc', 'p', 'g', 'Income', 'income');
    INSERT INTO transactions (id, plan_id, account_id, date, amount, transfer_transaction_id) VALUES
      ('t1', 'p', 'chq', '2026-10-01', 100000, NULL),
      ('t2', 'p', 'chq', '2026-10-05', -20000, 't3'), ('t3', 'p', 'tfsa', '2026-10-05', 20000, 't2'),
      ('t4', 'p', 'chq', '2026-10-06', -5000, 't5'), ('t5', 'p', 'visa', '2026-10-06', 5000, 't4');
    INSERT INTO transaction_lines (id, transaction_id, plan_id, category_id, amount, month) VALUES
      ('l1', 't1', 'p', 'inc', 100000, '2026-10'),
      ('l2', 't2', 'p', NULL, -20000, '2026-10'), ('l3', 't3', 'p', NULL, 20000, '2026-10'),
      ('l4', 't4', 'p', NULL, -5000, '2026-10'), ('l5', 't5', 'p', NULL, 5000, '2026-10');
    INSERT INTO plan_months (plan_id, month, income, uncategorised, uncategorised_available, uncategorised_count, assigned, overspent_in, funds_to_date)
      VALUES ('p', '2026-10', 100000, 0, 0, 0, 0, 0, 100000);
    INSERT INTO plan_revisions (plan_id, revision, created_at) VALUES ('p', 7, 0);`);
  return db;
}

/** Answers as D1 does through cf: a request's statements all happen, or none do. */
function cloudflare(db: DatabaseSync, before: (request: number) => void = () => {}) {
  let requests = 0;
  const read: Read = (args) => {
    expect(args.slice(0, 4)).toEqual(["d1", "query", "db-1", "--body"]);
    before(++requests);
    const { batch } = JSON.parse(args[4]!) as { batch: { sql: string; params: SQLInputValue[] }[] };
    // The API takes only text.
    expect(batch.flatMap((b) => b.params).filter((p) => typeof p !== "string")).toEqual([]);
    db.exec("BEGIN");
    try {
      const answers = batch.map(({ sql, params }) => ({ results: db.prepare(sql).all(...params) }));
      db.exec("COMMIT");
      return answers;
    } catch (error) {
      db.exec("ROLLBACK");
      throw new Stop(`cf d1 query didn't work.\n${String(error)}`);
    }
  };
  return { read, requests: () => requests };
}

const months = (db: DatabaseSync) =>
  db
    .prepare(
      "SELECT month, uncategorised, uncategorised_count AS count, funds_to_date AS funds FROM plan_months WHERE plan_id = 'p' ORDER BY month LIMIT 2",
    )
    .all();
const RIGHT = [
  { month: "2026-10", uncategorised: -20000, count: 1, funds: 100000 },
  { month: "2026-11", uncategorised: 0, count: 0, funds: 80000 },
];

describe("working out stored totals after a deploy", () => {
  it("puts right a plan the version before counted differently, then finds nothing to do", async () => {
    const db = database();
    expect(await updateTotals(cloudflare(db).read, "db-1")).toBe(1);
    expect(months(db)).toEqual(RIGHT);
    expect(db.prepare("SELECT revision FROM plan_revisions").all()).toEqual([{ revision: 8 }]);

    const again = cloudflare(db);
    expect(await updateTotals(again.read, "db-1")).toBe(0);
    expect(again.requests()).toBe(1);
  });

  it("starts over when the plan is changed meanwhile, keeping the change", async () => {
    const db = database();
    const { read } = cloudflare(db, (request) => {
      if (request !== 3) return;
      db.exec(`INSERT INTO plan_revisions (plan_id, revision, created_at) VALUES ('p', 8, 0);
        UPDATE transactions SET amount = 110000 WHERE id = 't1';
        UPDATE transaction_lines SET amount = 110000 WHERE id = 'l1';`);
    });
    expect(await updateTotals(read, "db-1")).toBe(1);
    expect(months(db).map((m) => m["funds"])).toEqual([110000, 90000]);
    expect(db.prepare("SELECT max(revision) AS revision FROM plan_revisions").get()).toEqual({ revision: 9 });
  });

  it("leaves a plan that's still being imported alone, and stops on any other failure", async () => {
    const db = database();
    const failing = cloudflare(db, (request) => {
      if (request === 2) throw new Stop("cf d1 query didn't work.");
    });
    await expect(updateTotals(failing.read, "db-1")).rejects.toMatchObject({
      cause: { message: "cf d1 query didn't work." },
    });
    const columns = db.prepare("SELECT name, type FROM pragma_table_info('ynab_uploads') WHERE \"notnull\" = 1").all();
    db.exec(
      `INSERT INTO ynab_uploads (${columns.map((c) => String(c["name"])).join(", ")}) VALUES (${columns.map((c) => (c["name"] === "plan_id" ? "'p'" : c["type"] === "integer" ? "0" : "''")).join(", ")})`,
    );
    expect(await updateTotals(cloudflare(db).read, "db-1")).toBe(0);
  });
});
