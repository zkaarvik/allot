import { expect, it } from "vitest";
import config from "../../cloudflare.config.ts?raw";
import { BACKUP_CRON, nextBackupAt } from "./backupSchedule";

const next = (at: string) => new Date(nextBackupAt(Date.parse(at))).toISOString();

it("backs up on Sundays at 11:00 UTC", () => {
  expect(next("2026-12-22T19:00:00Z")).toBe("2026-12-27T11:00:00.000Z");
  expect(next("2026-12-27T10:59:00Z")).toBe("2026-12-27T11:00:00.000Z");
  expect(next("2026-12-27T11:00:00Z")).toBe("2027-01-03T11:00:00.000Z");
  expect(next("2026-12-26T23:59:00Z")).toBe("2026-12-27T11:00:00.000Z");
});

it("runs on the schedule the Worker is deployed with", () => {
  expect(config).toContain(`triggers.scheduled({ schedule: "${BACKUP_CRON}" })`);
});
