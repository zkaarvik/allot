import { expect, test } from "./fixtures";

test("a failed backup leads to Settings, where backing up now is seen done", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await page.clock.install();
  const failed = { setUp: true, running: false, problem: "failed", last: null, nextAt: Date.now() + 86_400_000 };
  await page.route("**/api/backups", (route) => route.fulfill({ json: failed }));
  await page.goto(`/plans/${plan.id}/accounts`);
  const banner = page.getByRole("region", { name: "Backup problem" });
  await banner.getByRole("link", { name: "See backups" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Backups" })).toBeVisible();
  await expect(page.getByText("Next backup")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText("The last backup didn't finish.");
  await expect(banner).toBeHidden();
  // From here on, the server's own answers.
  await page.unroute("**/api/backups");
  await page.getByRole("button", { name: "Back up now" }).click();
  await expect(page.getByText(/^Backing up\. This takes/)).toBeVisible();
  // Allot asks every 5 seconds whether it's done.
  await expect(async () => {
    await page.clock.fastForward(5000);
    await expect(page.getByRole("listitem").filter({ hasText: /^Size\d/ })).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Back up now" })).toBeEnabled({ timeout: 60_000 });
});
