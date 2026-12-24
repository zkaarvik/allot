import { Decrypter } from "age-encryption";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { backupManifest, backupName, manifestKey, pageKey, secretsKey } from "../../domain/backup";
import { db, NOW, setup } from "../test/bankPlan";
import {
  type BackupProgress,
  finishBackup,
  NOT_BACKED_UP,
  PAGE_CHARACTERS,
  PAGE_ROWS,
  saveNextPage,
  startBackup,
  TABLES,
} from "./backup";

let plan: Awaited<ReturnType<typeof setup>>;
let minute = 0;
const nextBackup = () => backupName(NOW + 60_000 * minute++);

beforeAll(async () => {
  plan = await setup();
  // More payees than one page holds.
  const names = Array.from({ length: PAGE_ROWS * 2 }, (_, i) => `Payee ${i}`);
  for (let i = 0; i < names.length; i += 20) {
    await db
      .insert(s.payees)
      .values(names.slice(i, i + 20).map((name) => ({ id: `payee-${name}`, planId: plan.planId, name })));
  }
  // A table whose key is several columns, over a page boundary.
  const months = Array.from(
    { length: PAGE_ROWS + 30 },
    (_, i) => `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`,
  );
  for (const month of months)
    await db
      .insert(s.monthNotes)
      .values({ planId: plan.planId, month, notes: `Line one\nline two, "quoted" 🙂 ${month}` });
});

async function savePages(backup: string, whenDone?: () => Promise<void>) {
  let progress: BackupProgress = await startBackup(env, NOW);
  while (!progress.done) progress = await saveNextPage(env, backup, progress);
  await whenDone?.();
  return progress;
}

async function open(key: string) {
  const decrypter = new Decrypter();
  decrypter.addIdentity(env.TEST_BACKUP_PRIVATE_KEY);
  return decrypter.decrypt(new Uint8Array(await (await env.BACKUPS!.get(key))!.arrayBuffer()));
}

async function readPage(key: string) {
  const data = await open(key);
  const text = await new Response(
    new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip")),
  ).text();
  return text.split("\n").map((line) => JSON.parse(line) as unknown[]);
}

describe("a backup", () => {
  it("covers every table, or leaves it out on purpose", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT IN ('d1_migrations', 'fake_state')",
    ).all<{ name: string }>();
    expect([...TABLES.map((t) => t.name), ...NOT_BACKED_UP].sort()).toEqual(results.map((r) => r.name).sort());
    for (const table of TABLES) {
      expect(table.key.length).toBeGreaterThan(0);
      // The most arguments D1 allows a SQL function, which local D1 may not enforce.
      expect(table.columns.length).toBeLessThanOrEqual(32);
    }
  });

  it("holds every row as it is in the database", async () => {
    const backup = nextBackup();
    const progress = await savePages(backup);
    expect(await finishBackup(env, backup, progress, { now: NOW + 5000, keepChanged: false })).toEqual({
      kept: true,
      clean: true,
    });

    const manifest = backupManifest.parse(await (await env.BACKUPS!.get(manifestKey(backup)))!.json());
    expect(manifest).toMatchObject({ backup, clean: true, startedAt: NOW, finishedAt: NOW + 5000 });
    expect(JSON.parse(new TextDecoder().decode(await open(secretsKey(backup))))).toEqual({
      TOKEN_ENC_KEY: env.TOKEN_ENC_KEY,
    });
    expect(manifest.migrations.length).toBeGreaterThan(0);
    expect(manifest.tables.find((t) => t.name === "payees")!.pages).toBeGreaterThan(2);
    for (const table of manifest.tables) {
      const saved: unknown[][] = [];
      for (let page = 1; page <= table.pages; page++)
        saved.push(...(await readPage(pageKey(backup, table.name, page))));
      const stored = await env.DB.prepare(
        `SELECT ${table.columns.map((c) => `"${c}"`).join(", ")} FROM "${table.name}"`,
      ).raw();
      const sorted = (rows: unknown[][]) => rows.map((r) => JSON.stringify(r)).sort();
      expect(sorted(saved), table.name).toEqual(sorted(stored));
      expect(saved).toHaveLength(table.rows);
    }
  });

  it("keeps pages small when rows are long, and takes a row that's longer than a page", async () => {
    const entry = (id: string, length: number) => ({
      id,
      householdId: plan.ctx.user.householdId,
      planId: plan.planId,
      at: NOW,
      action: "test",
      summary: id,
      undo: "x".repeat(length),
    });
    for (const [id, length] of [
      ["a1", PAGE_CHARACTERS + 10],
      ["a2", 120_000],
      ["a3", 120_000],
      ["a4", 10],
    ] as const)
      await db.insert(s.activityLog).values(entry(id, length));
    const backup = nextBackup();
    const { tables } = await savePages(backup);
    const table = tables.find((t) => t.name === "activity_log")!;
    const pages: string[][] = [];
    for (let page = 1; page <= table.pages; page++)
      pages.push(
        (await readPage(pageKey(backup, table.name, page))).map((r) => r[0] as string).filter((id) => /^a\d$/.test(id)),
      );
    expect(pages.filter((p) => p.length > 0)).toEqual([["a1"], ["a2"], ["a3", "a4"]]);
    expect(pages.flat()).toHaveLength(4);
  });

  it("isn't kept when something changed while it was made, unless it's the second try", async () => {
    const backup = nextBackup();
    const progress = await savePages(backup, async () => {
      await db.insert(s.payees).values({ id: "payee-late", planId: plan.planId, name: "Added meanwhile" });
    });
    expect(await finishBackup(env, backup, progress, { now: NOW, keepChanged: false })).toEqual({
      kept: false,
      clean: false,
    });
    expect(await env.BACKUPS!.get(manifestKey(backup))).toBeNull();
    expect(await finishBackup(env, backup, progress, { now: NOW, keepChanged: true })).toEqual({
      kept: true,
      clean: false,
    });
    expect(await (await env.BACKUPS!.get(manifestKey(backup)))!.json()).toMatchObject({ clean: false });
    await db.delete(s.payees).where(eq(s.payees.id, "payee-late"));
  });

  it("notices a change that leaves the number of rows alone, from the plan's revision", async () => {
    const backup = nextBackup();
    const progress = await savePages(backup);
    const moved = { ...progress, revisions: "[]" };
    expect(await finishBackup(env, backup, moved, { now: NOW, keepChanged: false })).toEqual({
      kept: false,
      clean: false,
    });
  });

  it("stops when there's no bucket or key", async () => {
    await expect(startBackup({ ...env, BACKUPS: undefined }, NOW)).rejects.toThrow("Backups aren't set up");
    await expect(startBackup({ ...env, BACKUP_PUBLIC_KEY: "none" }, NOW)).rejects.toThrow("Backups aren't set up");
  });
});
