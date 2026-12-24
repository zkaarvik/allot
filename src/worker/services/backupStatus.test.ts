import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import * as s from "../../db/schema";
import { OVERDUE_AFTER, STUCK_AFTER } from "../../domain/backupSchedule";
import { api, db } from "../test/api";
import { seedDevData } from "../devSeed";
import type { BackupParams } from "../workflows/start";
import { backupDone, backupFailed, backupStatus, requestBackup, runWeeklyBackup } from "./backupStatus";

const NOW = Date.UTC(2026, 11, 27, 11);
const production: Env = { ...env, ENVIRONMENT: "production" };
const notSetUp = { ...production, BACKUPS: undefined } as unknown as Env;

function stubWorkflow(fail = false) {
  const started: string[] = [];
  const workflow = {
    async create({ id }: { id: string }) {
      if (fail) throw new Error("Workflows are down");
      started.push(id);
      return { id };
    },
  } as unknown as Workflow<BackupParams>;
  return { workflow, started };
}

beforeEach(async () => {
  await db.delete(s.backups);
  await seedDevData(db);
  await db.update(s.households).set({ createdAt: NOW });
});

const statusAt = (now: number, of = production) => backupStatus(of, db, now);

it("follows a backup from start to done, and starts one at a time", async () => {
  expect(await statusAt(NOW)).toMatchObject({ setUp: true, running: false, problem: null, last: null });
  const { workflow, started } = stubWorkflow();
  const name = await requestBackup(production, db, workflow, NOW);
  expect(name).toBe("2026-12-27T1100Z");
  expect(await requestBackup(production, db, workflow, NOW + 120_000)).toBe(name);
  expect(started).toEqual([`${name}-1-1`]);
  expect(await statusAt(NOW + 60_000)).toMatchObject({ running: true, problem: null });

  await backupDone(db, name, { clean: true, rows: 10, bytes: 2048 }, NOW + 180_000);
  expect(await statusAt(NOW + 200_000)).toMatchObject({
    running: false,
    problem: null,
    last: { at: NOW, bytes: 2048, clean: true },
  });
  expect(await requestBackup(production, db, workflow, NOW + 300_000)).toBe("2026-12-27T1105Z");
});

it("says a backup failed, keeps the last good one, and clears once another works", async () => {
  const { workflow } = stubWorkflow();
  const good = await requestBackup(production, db, workflow, NOW);
  await backupDone(db, good, { clean: true, rows: 1, bytes: 1 }, NOW);
  const bad = await requestBackup(production, db, workflow, NOW + 600_000);
  await backupFailed(db, bad, "exceeded CPU", NOW + 700_000);
  expect(await statusAt(NOW + 800_000)).toMatchObject({ running: false, problem: "failed", last: { at: NOW } });
  const again = await requestBackup(production, db, workflow, NOW + 900_000);
  expect(await statusAt(NOW + 900_000)).toMatchObject({ running: true, problem: null });
  await backupDone(db, again, { clean: true, rows: 1, bytes: 1 }, NOW + 950_000);
  expect(await statusAt(NOW + 960_000)).toMatchObject({ problem: null });
});

it("counts one that never ended, or never started, as failed", async () => {
  await requestBackup(production, db, stubWorkflow().workflow, NOW);
  expect(await statusAt(NOW + STUCK_AFTER)).toMatchObject({ running: false, problem: "failed" });
  await expect(requestBackup(production, db, stubWorkflow(true).workflow, NOW + STUCK_AFTER)).rejects.toThrow(
    "Workflows are down",
  );
  expect(await statusAt(NOW + STUCK_AFTER + 1000)).toMatchObject({ running: false, problem: "failed" });
});

it("notices a missed week, except in development, which has no cron", async () => {
  expect(await statusAt(NOW + OVERDUE_AFTER + 1)).toMatchObject({ problem: "overdue", last: null });
  const name = await requestBackup(production, db, stubWorkflow().workflow, NOW);
  await backupDone(db, name, { clean: true, rows: 1, bytes: 1 }, NOW);
  expect(await statusAt(NOW + OVERDUE_AFTER)).toMatchObject({ problem: null });
  expect(await statusAt(NOW + OVERDUE_AFTER + 1)).toMatchObject({ problem: "overdue" });
  expect(await statusAt(NOW + OVERDUE_AFTER + 1, { ...env, ENVIRONMENT: "development" })).toMatchObject({
    problem: null,
  });
});

it("does nothing without a bucket", async () => {
  const { workflow, started } = stubWorkflow();
  expect(await statusAt(NOW + OVERDUE_AFTER * 2, notSetUp)).toEqual({ setUp: false });
  await runWeeklyBackup(notSetUp, db, workflow, NOW);
  expect(started).toEqual([]);
  await expect(requestBackup(notSetUp, db, workflow, NOW)).rejects.toMatchObject({ code: "backups_not_set_up" });
  await runWeeklyBackup(production, db, workflow, NOW);
  expect(started).toEqual(["2026-12-27T1100Z-1-1"]);
});

it("answers the status to someone signed in", async () => {
  const res = await api.backups.$get();
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ setUp: true, running: false });
});
