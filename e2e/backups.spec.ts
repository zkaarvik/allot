import { expect, test } from "./fixtures";

test("back up now from Settings, and see it done", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await page.clock.install();
  await page.goto(`/plans/${plan.id}/settings/backups`);
  await expect(page.getByRole("heading", { level: 1, name: "Backups" })).toBeVisible();
  await expect(page.getByText("Next backup")).toBeVisible();
  await page.getByRole("button", { name: "Back up now" }).click();
  await expect(page.getByText(/^Backing up\. This takes/)).toBeVisible();
  // Allot asks every 5 seconds whether it's done.
  await expect(async () => {
    await page.clock.fastForward(5000);
    await expect(page.getByRole("listitem").filter({ hasText: /^Size\d/ })).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Back up now" })).toBeEnabled({ timeout: 60_000 });
});

test("a failed backup shows on every screen but Settings, until another one starts", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  let status = {
    setUp: true,
    running: false,
    problem: "failed" as string | null,
    last: null,
    nextAt: Date.now() + 86_400_000,
  };
  await page.route("**/api/backups", async (route) => {
    if (route.request().method() === "POST") status = { ...status, running: true, problem: null };
    await route.fulfill({ json: route.request().method() === "POST" ? { backup: "2026-12-27T1100Z" } : status });
  });
  const banner = page.getByRole("region", { name: "Backup problem" });
  await page.goto(`/plans/${plan.id}/accounts`);
  await expect(banner).toContainText("The last backup didn't finish.");
  await banner.getByRole("link", { name: "See backups" }).click();
  await expect(page.getByRole("alert")).toHaveText("The last backup didn't finish.");
  await expect(banner).toBeHidden();
  await page.goto(`/plans/${plan.id}`);
  await banner.getByRole("button", { name: "Back up now" }).click();
  await expect(banner).toBeHidden();
});
