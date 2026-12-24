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
