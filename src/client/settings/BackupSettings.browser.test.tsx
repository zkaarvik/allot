/** Backups in Settings, with the API played by the test. */
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { BackupStatus } from "../lib/backups";
import { showScreen } from "../test/screen";
import { BackupSettings } from "./BackupSettings";

test("backing up now is seen done, by asking again while it's under way", async () => {
  let status: BackupStatus = {
    setUp: true,
    running: false,
    problem: "failed",
    last: null,
    nextAt: Date.now() + 86_400_000,
  };
  let reads = 0;
  await showScreen(BackupSettings, {
    at: "/settings/backups",
    answers: {
      "GET /api/backups": () => {
        if (status.running && ++reads === 2)
          status = { ...status, running: false, last: { at: Date.now(), bytes: 5_200_000, clean: true } };
        return status;
      },
      "POST /api/backups": () => {
        status = { ...status, running: true, problem: null };
        return { backup: "2026-12-27T1100Z" };
      },
    },
  });
  await expect.element(page.getByRole("alert")).toHaveTextContent("The last backup didn't finish.");
  await userEvent.click(page.getByRole("button", { name: "Back up now" }));
  await expect.element(page.getByRole("button", { name: "Backing up…" })).toBeDisabled();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  // Allot asks every 5 seconds whether it's done.
  await expect.element(page.getByText("5.2 MB"), { timeout: 8000 }).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Back up now" })).toBeEnabled();
});
