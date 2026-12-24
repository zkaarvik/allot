import { describe, expect, it } from "vitest";
import { backupProblem, type BackupStatus } from "./backups";

const status = (change: Partial<BackupStatus>): BackupStatus => ({
  setUp: true,
  running: false,
  problem: null,
  last: null,
  nextAt: 0,
  ...change,
});

describe("what's said about a backup problem", () => {
  it("is nothing while there's none", () => {
    expect(backupProblem(status({}))).toBeNull();
  });

  it("tells a failed backup from a missed week, and from never having had one", () => {
    const last = { at: 0, bytes: 2048, clean: true } as BackupStatus["last"];
    expect(backupProblem(status({ problem: "failed", last }))).toBe("The last backup didn't finish.");
    expect(backupProblem(status({ problem: "overdue", last }))).toBe(
      "There hasn't been a backup for more than a week.",
    );
    expect(backupProblem(status({ problem: "overdue" }))).toBe("Allot hasn't been backed up yet.");
  });
});
