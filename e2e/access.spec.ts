/**
 * Allot as it's deployed, opened by someone who got past Cloudflare Access. That every route refuses them is in
 * src/worker/app.test.ts.
 */
import { expect, test } from "playwright/test";

test("the app says why it can't open", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("The request has no Cloudflare Access token.")).toBeVisible();
});
