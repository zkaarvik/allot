import type { Locator } from "playwright/test";
import { expect, test } from "./fixtures";

test("give money a job, add to it, and cover an overspent category", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Earls Kitchen", 40, plan.diningOut);
  await page.goto(`/plans/${plan.id}`);

  const coin = page.getByRole("region", { name: "Waiting for a job" });
  await expect(coin.getByText("$1,000.00", { exact: true })).toBeVisible();

  // Typed in place: Enter saves and moves to the next category.
  const groceries = page.getByRole("textbox", { name: "Assigned to Groceries" });
  await groceries.click();
  await page.keyboard.type("300");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Assigned to Dining out" })).toBeFocused();
  await expect(coin.getByText("$700.00", { exact: true })).toBeVisible();

  // Ctrl-Z works from the next field too, which hasn't been typed in.
  await page.keyboard.press("Control+z");
  await expect(groceries).toHaveValue("$0.00");
  await expect(coin.getByText("$1,000.00", { exact: true })).toBeVisible();
  await groceries.click();
  await page.keyboard.type("300");
  await page.keyboard.press("Enter");
  await expect(coin.getByText("$700.00", { exact: true })).toBeVisible();

  // Maths works on what's there.
  await groceries.click();
  await page.keyboard.type("+50");
  await page.keyboard.press("Enter");
  await expect(groceries).toHaveValue("$350.00");
  await expect(coin.getByText("$650.00", { exact: true })).toBeVisible();

  // Reaching every target is offered only while enough money is waiting.
  await allot.api("PATCH", `/plans/${plan.id}/categories/${plan.groceries}`, { monthlyTarget: 1000_00 });
  await page.reload();
  await expect(coin.getByRole("button", { name: "Assign $650.00 to reach 1 target" })).toBeVisible();
  await allot.api("PATCH", `/plans/${plan.id}/categories/${plan.groceries}`, { monthlyTarget: 1000_01 });
  await page.reload();
  await expect(coin.getByText("$650.00", { exact: true })).toBeVisible();
  // The category says only what's missing from its target.
  await expect(page.getByText("$650.01 under target")).toBeVisible();
  await expect(coin.getByRole("button", { name: /to reach 1 target/ })).toHaveCount(0);

  // Cover the overspent category from Groceries.
  await page.getByRole("button", { name: /^Dining out: −\$40\.00 available/ }).click();
  await page.getByRole("dialog", { name: "Cover Dining out" }).getByRole("option", { name: /Groceries/ }).click();
  await expect(page.getByRole("button", { name: /^Dining out: \$0\.00 available/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Groceries: \$310\.00 available/ })).toBeVisible();

  await page.reload();
  await expect(groceries).toHaveValue("$310.00");
  await expect(coin.getByText("$650.00", { exact: true })).toBeVisible();
});

test("a category's details open beside the plan, follow the category being worked on, and stay from month to month", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 120, plan.groceries);
  await page.goto(`/plans/${plan.id}`);

  const name = page.getByRole("button", { name: "Groceries", exact: true });
  await name.click();
  const details = page.getByRole("region", { name: "Groceries", exact: true });
  await expect(details.getByText("−$120.00").first()).toBeVisible();
  await expect(details.getByRole("region", { name: "Spent by month" }).getByText("$120.00")).toBeVisible();
  await expect(details.getByRole("link", { name: "Costco" })).toBeVisible();

  // Setting Assigned from here changes the plan, and what's left.
  await details.getByRole("button", { name: /^Bring Available to zero/ }).click();
  await expect(page.getByRole("textbox", { name: "Assigned to Groceries" })).toHaveValue("$120.00");
  await expect(details.getByRole("button", { name: "Move money" })).toBeVisible();
  // It isn't offered once nothing is left over; an amount that's already assigned says so.
  await expect(details.getByRole("button", { name: /^Bring Available to zero/ })).toHaveCount(0);
  await page.getByRole("textbox", { name: "Assigned to Groceries" }).fill("0");
  await page.keyboard.press("Shift+Enter");
  await name.click();
  await expect(details.getByRole("button", { name: /^Assigned last month.*Current/ })).toBeDisabled();

  // Working on another category shows that one's.
  await page.getByRole("textbox", { name: "Assigned to Dining out" }).click();
  await expect(page.getByRole("region", { name: "Dining out", exact: true })).toBeVisible();
  await expect(details).toHaveCount(0);
  await name.click();

  await page.getByRole("main").getByRole("link").first().click();
  await expect(details.getByRole("region", { name: /^Transactions in / }).getByText("None")).toBeVisible();

  await details.getByRole("button", { name: "Close the details" }).click();
  await expect(details).toHaveCount(0);
  await expect(name).toBeFocused();

  // Any part of a row opens them: its amounts, the field for Assigned (from the keyboard too), and what's available.
  const close = page.getByRole("button", { name: "Close the details" });
  const row = page.getByRole("main").locator("div").filter({ has: name }).last();
  await row.click({ position: { x: 250, y: 8 } });
  await expect(details).toBeVisible();
  await close.click();
  await expect(details).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("textbox", { name: "Assigned to Groceries" })).toBeFocused();
  await expect(details).toBeVisible();
  await close.click();
  await page.getByRole("button", { name: /^Groceries: .* available/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details).toBeVisible();
  await close.click();

  // With less room the plan has all of it until a category is opened. Its amounts can be used without opening it.
  const assigned = page.getByRole("textbox", { name: "Assigned to Groceries" });
  const spent = page.getByRole("region", { name: /^Totals for/ }).getByText("Spent");
  await page.setViewportSize({ width: 1024, height: 900 });
  await assigned.click();
  await expect(assigned).toBeFocused();
  await expect(details).toHaveCount(0);
  await expect(spent).toBeVisible();
  await name.click();
  await expect(details).toBeVisible();
  await expect(spent).toBeHidden();

  // With less still they're over the plan, clear of the names and Assigned, until Escape.
  await page.setViewportSize({ width: 660, height: 900 });
  const right = async (l: Locator) => (await l.boundingBox())!.x + (await l.boundingBox())!.width;
  await expect.poll(async () => (await right(assigned)) <= (await details.boundingBox())!.x).toBe(true);
  await name.focus();
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);

  // On a phone they're in a sheet over the plan, with the same amounts to assign.
  await page.setViewportSize({ width: 390, height: 844 });
  await name.click();
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Spent last month/ })).toBeVisible();
});

test("the arrow keys go from category to category, however one was opened", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  // In a group of its own, so the arrows cross from one group to the next.
  await page.goto(`/plans/${plan.id}`);
  await page.getByRole("button", { name: "Add a group" }).click();
  await page.getByRole("textbox", { name: "Group name" }).fill("Later");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Add a category to Later" }).click();
  await page.getByRole("textbox", { name: "Category name" }).fill("Gifts");
  await page.keyboard.press("Enter");
  const field = (name: string) => page.getByRole("textbox", { name: `Assigned to ${name}`, exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const details = (name: string) => page.getByRole("region", { name, exact: true });
  await expect(field("Gifts")).toBeVisible();
  const [first, second, third] = ["Groceries", "Dining out", "Gifts"] as const;

  // From a category's name, to the next one's amount, ready to be typed over.
  await button(first).click();
  await page.keyboard.press("ArrowDown");
  await expect(field(second)).toBeFocused();
  await expect(details(second)).toBeVisible();
  await page.keyboard.type("25");
  await page.keyboard.press("ArrowDown");
  await expect(field(third)).toBeFocused();
  await expect(field(second)).toHaveValue("$25.00");

  // From an empty part of a row, and after Escape.
  const row = page.getByRole("main").locator("div").filter({ has: button(second) }).last();
  await row.click({ position: { x: 250, y: 8 } });
  await page.keyboard.press("ArrowUp");
  await expect(field(first)).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowDown");
  await expect(field(second)).toBeFocused();

  // The first and last stay where they are, still ready for an amount.
  await field(first).click();
  await page.keyboard.type("10");
  await page.keyboard.press("ArrowUp");
  await expect(field(first)).toBeFocused();
  await page.keyboard.type("15");
  await page.keyboard.press("ArrowDown");
  await expect(field(first)).toHaveValue("$15.00");

  // In a list that's open over the plan, the arrows are the list's.
  await page.getByRole("button", { name: new RegExp(`^${second}: .* available`) }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(field(third)).not.toBeFocused();
});
