/** Someone new: Cloudflare Access let them in, but Allot has never seen their email. */
import { expect, test } from "playwright/test";
import { APP_URL } from "./addresses";

test("someone new sets up their plan, then adds an account and categories", async ({ page }) => {
  const email = `jamie-${Math.random().toString(36).slice(2, 8)}@allot.test`;
  await page.request.post("/api/dev/arrive", { data: { email }, headers: { Origin: APP_URL } });

  // A link someone shared goes to setup first.
  await page.goto("/plans/01JDEVPLANSAM0000000000000/accounts");
  await expect(page.getByRole("heading", { name: "Set up your plan" })).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
  // The household is already there, so its bank country isn't asked for.
  await expect(page.getByRole("button", { name: /Country your banks are in/ })).toHaveCount(0);

  await expect(page.getByText("You can import from YNAB on the next screen.")).toBeVisible();
  await page.getByRole("button", { name: "Make plan" }).click();
  await expect(page.getByRole("alert")).toHaveText("Enter your name.");
  await page.getByRole("textbox", { name: "Your name" }).fill("Jamie");
  await expect(page.getByRole("textbox", { name: "Plan name" })).toHaveValue("Jamie's plan");
  await page.getByRole("button", { name: "Make plan" }).click();

  const start = page.getByRole("region", { name: "Get this plan started" });
  await expect(start).toBeVisible();
  await expect(start.getByRole("button", { name: "Import from YNAB" })).toBeVisible();

  await expect(page.getByRole("region", { name: "Waiting for a job" })).toContainText("no money yet");

  await start.getByRole("button", { name: "Add an account" }).click();
  const account = page.getByRole("dialog", { name: "Add an account" });
  await account.getByRole("textbox", { name: "Account name" }).fill("Chequing");
  await account.getByRole("textbox", { name: "Balance", exact: true }).fill("1000");
  await account.getByRole("button", { name: "Add", exact: true }).click();
  await expect(start.getByText("1 account added.")).toBeVisible();
  // The money is waiting, but there's no category to assign it to yet.
  const coin = page.getByRole("region", { name: "Waiting for a job" });
  await expect(coin.getByText("$1,000.00", { exact: true })).toBeVisible();
  await expect(coin.getByRole("button", { name: /^Assign/ })).toHaveCount(0);
  // Still offered, saying what it would replace.
  await expect(start.getByText(/which replaces what's here/)).toBeVisible();
  await expect(start.getByRole("button", { name: "Import from YNAB" })).toBeVisible();

  // Their own groups and categories, added together. Undo brings the first step back.
  await start.getByRole("button", { name: "Add your own" }).click();
  const own = page.getByRole("dialog", { name: "Add your own categories" });
  await expect(own.getByRole("textbox", { name: "Name for group 1" })).toBeFocused();
  await page.keyboard.type("Cottage");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Firewood");
  await own.getByRole("button", { name: "Add 1 category" }).click();
  await expect(own).toBeHidden();
  await expect(start).toBeHidden();
  await expect(page.getByRole("button", { name: "Firewood", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).first().click();
  await expect(start).toBeVisible();

  await start.getByRole("button", { name: "Choose categories" }).click();
  const choose = page.getByRole("dialog", { name: "Choose categories" });
  await choose.getByRole("textbox", { name: "Name for Mortgage" }).fill("Strata fees");
  await expect(choose.getByRole("checkbox", { name: "Add Strata fees" })).toBeChecked();
  await choose.getByRole("button", { name: /^Add \d+ categories$/ }).click();

  await expect(choose).toBeHidden();
  await expect(start).toBeHidden();
  await expect(page.getByRole("button", { name: "Strata fees", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Assign $1,000.00" })).toBeVisible();
});
