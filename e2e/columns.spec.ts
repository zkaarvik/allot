/** Column widths in the register: set by dragging, remembered on the device, and cut-off text shown on hover. */
import type { Locator, Page } from "playwright/test";
import { expect, importStatement, test } from "./fixtures";

const edge = (region: Locator, column: string) => region.getByRole("separator", { name: `Width of ${column}`, exact: true });
const widthOf = async (cell: Locator) => (await cell.boundingBox())!.width;

async function drag(page: Page, handle: Locator, by: number) {
  const box = (await handle.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by / 2, y);
  await page.mouse.move(x + by, y);
  await page.mouse.up();
}

test("the register's columns keep the widths they're dragged to", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  const payee = "The Very Long Name of a Neighbourhood Hardware and Garden Supply Store Limited";
  await allot.spend(plan, payee, 120, plan.groceries);
  await importStatement(allot, plan);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const list = page.getByRole("region", { name: "Transactions" });
  const category = list.getByText("Groceries", { exact: true });
  const amount = list.getByText("−$120.00");
  const waiting = page.getByRole("region", { name: "To approve" }).getByRole("button", { name: /^Change Save-On-Foods/ }).first();
  const row = list.getByRole("button", { name: /^Change The Very Long/ });
  const x = async (l: Locator) => (await l.boundingBox())!.x;
  await expect(category).toBeVisible();
  const [categoryBefore, amountBefore, waitingBefore] = [await x(category), await x(amount), await x(waiting)];

  await drag(page, edge(list, "Payee"), -40);
  expect(Math.abs((await x(category)) - categoryBefore + 40)).toBeLessThan(2);
  expect(await x(amount)).toBeCloseTo(amountBefore, 0);

  // The date takes room from the payee, in what waits to be approved too.
  await drag(page, edge(list, "Date"), 20);
  expect(Math.abs((await x(waiting)) - waitingBefore - 20)).toBeLessThan(2);

  // The rest of a name that's cut off shows on hover; one that fits has nothing more to show.
  await row.hover();
  await expect(row).toHaveAttribute("title", payee);
  await category.hover();
  await expect(category).not.toHaveAttribute("title");

  const kept = await x(category);
  await page.reload();
  await expect(category).toBeVisible();
  expect(await x(category)).toBeCloseTo(kept, 0);

  // Changing a row in place keeps the columns.
  await category.click();
  await expect(list.getByRole("form")).toBeVisible();
  expect(Math.abs((await x(list.getByRole("combobox", { name: "Category" }))) - kept)).toBeLessThan(3);
  await page.keyboard.press("Escape");

  await edge(list, "Payee").focus();
  await page.keyboard.press("ArrowRight");
  expect(Math.abs((await x(category)) - kept - 16)).toBeLessThan(2);

  // The date goes narrower than its field, which gets its room back while a row is changed.
  await drag(page, edge(list, "Date"), -200);
  expect(await widthOf(list.locator("[data-column-names] > span").first())).toBeCloseTo(60, 0);
  await category.click();
  expect(await widthOf(list.getByLabel("Date", { exact: true }))).toBeGreaterThanOrEqual(123.5);
  await page.keyboard.press("Escape");

  await edge(list, "Payee").dblclick();
  expect(Math.abs((await x(category)) - categoryBefore)).toBeLessThan(2);
  await page.reload();
  await expect(category).toBeVisible();
  expect(Math.abs((await x(category)) - categoryBefore)).toBeLessThan(2);
});

test("the sidebar keeps the width it's dragged to, and collapses to a strip that still opens each account", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await page.goto(`/plans/${plan.id}`);
  const handle = page.getByRole("separator", { name: "Width of the sidebar" });
  const accounts = page.getByRole("navigation", { name: "Accounts" });
  await expect(accounts.getByRole("link", { name: /^Chequing/ })).toBeVisible();

  await drag(page, handle, 60);
  await expect(handle).toHaveAttribute("aria-valuenow", "340");
  await page.reload();
  await expect(handle).toHaveAttribute("aria-valuenow", "340");

  await drag(page, handle, -300);
  await expect(handle).toHaveAttribute("aria-valuetext", "Collapsed");
  await expect(accounts).toBeHidden();
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Accounts" }).click();
  await page.getByRole("dialog", { name: "Accounts" }).getByRole("link", { name: /^Chequing/ }).click();
  await expect(page).toHaveURL(`/plans/${plan.id}/accounts/${plan.accountId}`);
  await expect(page.getByRole("dialog")).toBeHidden();

  // Expanded, it has the width it had.
  await page.getByRole("button", { name: "Expand the sidebar" }).click();
  await expect(handle).toHaveAttribute("aria-valuenow", "340");
  await expect(accounts).toBeVisible();

  // A smaller window has the strip, without a choice, and accounts can be added from it.
  await page.setViewportSize({ width: 800, height: 900 });
  await expect(accounts).toBeHidden();
  await expect(handle).toHaveCount(0);
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Accounts" }).click();
  await page.getByRole("dialog", { name: "Accounts" }).getByRole("button", { name: "Add an account" }).click();
  await expect(page.getByRole("dialog", { name: /Add an account/ })).toBeVisible();
});
