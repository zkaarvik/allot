/**
 * The Fake bank's state (technical design §9.5): its clock, and switches per link that the dev controls
 * set. Kept in a `fake_state` table that only development creates, the first time it's used, so it
 * never exists in production and isn't in the migrations.
 */
import { DEFAULT_TIME_ZONE, todayIn } from "../../../domain/months";

export type FakeSwitch = "login_broken" | "down" | "new_accounts" | "revoked";
export const fakeSwitches: readonly FakeSwitch[] = ["login_broken", "down", "new_accounts", "revoked"];

/** Creates the table if it isn't there yet: cheap, and right even when a test run resets the database. */
async function table(db: D1Database) {
  await db.prepare("CREATE TABLE IF NOT EXISTS fake_state (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)").run();
}

async function read(db: D1Database, key: string): Promise<string | null> {
  await table(db);
  const row = await db.prepare("SELECT value FROM fake_state WHERE key = ?").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

async function write(db: D1Database, key: string, value: string | null) {
  await table(db);
  if (value === null) await db.prepare("DELETE FROM fake_state WHERE key = ?").bind(key).run();
  else
    await db
      .prepare(
        "INSERT INTO fake_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      )
      .bind(key, value)
      .run();
}

/** The Fake bank's today: the real date in the household's time zone until the clock is moved. */
export async function fakeToday(db: D1Database, now: number, timeZone: string = DEFAULT_TIME_ZONE): Promise<string> {
  return (await read(db, "clock")) ?? todayIn(timeZone, now);
}

export async function setFakeToday(db: D1Database, date: string | null) {
  await write(db, "clock", date);
}

export async function fakeSwitchesFor(db: D1Database, itemId: string): Promise<Set<FakeSwitch>> {
  const value = await read(db, `switches:${itemId}`);
  return new Set(value ? (JSON.parse(value) as FakeSwitch[]) : []);
}

export async function setFakeSwitch(db: D1Database, itemId: string, name: FakeSwitch, on: boolean) {
  const switches = await fakeSwitchesFor(db, itemId);
  if (on) switches.add(name);
  else switches.delete(name);
  await write(db, `switches:${itemId}`, switches.size > 0 ? JSON.stringify([...switches]) : null);
}
