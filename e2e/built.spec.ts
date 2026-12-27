/**
 * The app as it's built to deploy (`server.ts built`). The other tests use Vite's dev server, which has no bundle,
 * service worker or Content Security Policy, so an update that breaks one of those would only show here.
 */
import type { Page } from "playwright/test";
import { CONTENT_SECURITY_POLICY } from "../scripts/securityHeaders";
import { expect, pairedPlans, test } from "./fixtures";

/** What goes wrong on the page, filled in as it happens: errors, what the policy blocks, and what doesn't load. */
function problemsOn(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
  });
  return problems;
}

test.describe("from the network", () => {
  // Without the service worker, every script comes from the server.
  test.use({ serviceWorkers: "block" });

  test("every screen opens, with nothing missing or blocked", async ({ page, allot }) => {
    const { mine: plan } = await pairedPlans(allot);
    await allot.spend(plan, "Costco", 75, plan.groceries);
    const problems = problemsOn(page);
    // Each screen's address, and a heading only it has.
    for (const [path, heading] of [
      ["", "Everyday"],
      ["/accounts", "All accounts"],
      [`/accounts/${plan.accountId}`, "Chequing"],
      ["/settle", /^Nothing to settle/],
      ["/reports", "Reports"],
      ["/activity", "Activity"],
      ["/connections", "Bank links"],
      ["/rules", "Payee rules"],
      ["/import", "Import from YNAB"],
      ["/settings", "Name and currency"],
      ["/settings/shared-expenses", "Shared expenses"],
      ["/settings/household", "Household"],
      ["/settings/backups", "Backups"],
      ["/settings/device", "Data on this device"],
    ] as const) {
      const response = await page.goto(`/plans/${plan.id}${path}`);
      expect(response!.headers()["content-security-policy"]).toBe(CONTENT_SECURITY_POLICY);
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { name: heading, exact: true }).first()).toBeVisible();
      // What loads after the heading can go wrong too.
      await page.waitForLoadState("networkidle");
      expect(problems, `problems on ${path || "the plan"}`).toEqual([]);
    }
  });
});

/** Whether the data the page has saved on the device mentions this. */
const isSaved = (page: Page, text: string) =>
  page.evaluate<boolean>(`new Promise((resolve, reject) => {
    const opening = indexedDB.open("keyval-store");
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const reading = opening.result.transaction("keyval").objectStore("keyval").getAll();
      reading.onerror = () => reject(reading.error);
      reading.onsuccess = () => {
        opening.result.close();
        resolve(JSON.stringify(reading.result).includes(${JSON.stringify(text)}));
      };
    };
  })`);

test("the app opens offline, with what it saved", async ({ page, context, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 75, plan.groceries);
  // Opened first, so its month is saved along with the account.
  await page.goto(`/plans/${plan.id}`);
  // Not a category's name, which shows before the month does.
  const month = page.getByRole("button", { name: "Add a group" });
  await expect(month).toBeVisible();
  await page.getByRole("link", { name: /^Chequing/ }).click();
  const costco = page.getByRole("region", { name: "Transactions" }).getByText("Costco");
  await expect(costco).toBeVisible();
  await page.evaluate("navigator.serviceWorker.ready.then(() => undefined)");
  await expect.poll(() => isSaved(page, "Costco")).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(costco).toBeVisible();
  // Each whole screen is saved, so the bar says when, not that part of it is missing.
  const saved = page.getByRole("status").getByText(/^Offline: read-only\. Saved /);
  await expect(saved).toBeVisible();

  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(month).toBeVisible();
  await expect(saved).toBeVisible();
});
