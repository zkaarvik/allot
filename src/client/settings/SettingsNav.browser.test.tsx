/** The list of settings, with the API played by the test. */
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import type { BackupStatus } from "../lib/backups";
import { showScreen } from "../test/screen";
import { SettingsNav } from "./SettingsNav";

test("a phone's list has the import from YNAB too", async () => {
  await page.viewport(390, 800);
  await showScreen(() => <SettingsNav planId="p1" open={null} />, {
    at: "/settings",
    answers: {
      "GET /api/me": () => ({ plans: [] }),
      "GET /api/plans/p1/categories": () => ({ groups: [] }),
      "GET /api/backups": () =>
        ({ setUp: true, running: false, problem: null, last: null, nextAt: 0 }) satisfies BackupStatus,
    },
  });
  await expect
    .element(page.getByRole("link", { name: "Import from YNAB" }))
    .toHaveAttribute("href", "/plans/p1/import");
});
