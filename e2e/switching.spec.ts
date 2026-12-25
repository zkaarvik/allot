import { addMonths } from "../src/domain/months";
import { expect, test, today } from "./fixtures";

test("the header names the open plan, and its menu opens another on the same screen", async ({ page, allot }) => {
  const robin = await allot.newPlan("Robin");
  const jamie = await allot.newPlan("Jamie");
  const header = page.getByRole("banner");

  // The month, then a section, stay the same.
  for (const section of ["2026-01", "activity"]) {
    await page.goto(`/plans/${robin.id}/${section}`);
    await expect(header.getByText(jamie.name)).toHaveCount(0);
    await header.getByRole("button", { name: robin.name }).click();
    await expect(page.getByRole("menuitem", { name: robin.name })).toContainText("Open now");
    await page.getByRole("menuitem", { name: jamie.name }).click();
    await expect(page).toHaveURL(new RegExp(`/plans/${jamie.id}/${section}$`));
    await expect(header.getByRole("button", { name: jamie.name })).toBeVisible();
  }
});

test("each section returns to where it was left, after a reload too, and its open tab goes to its start", async ({
  page,
  allot,
}) => {
  const robin = await allot.newPlan("Robin");
  const jamie = await allot.newPlan("Jamie");
  const at = (path: string) => new RegExp(`/plans/${robin.id}${path}$`);
  const nav = page.getByRole("navigation", { name: "Main" });
  const open = (name: string) => nav.getByRole("link", { name }).click();

  await page.goto(`/plans/${robin.id}/2026-01`);
  await expect(page.getByRole("region", { name: "Waiting for a job" })).toBeVisible();
  await open("Accounts");
  await page
    .getByRole("navigation", { name: "Accounts" })
    .getByRole("link", { name: /^Chequing/ })
    .click();
  await expect(page).toHaveURL(at(`/accounts/${robin.accountId}`));
  await open("Reports");
  await page.getByRole("button", { name: "Net worth" }).click();
  await expect(page).toHaveURL(/report=net-worth/);

  await open("Plan");
  await expect(page).toHaveURL(at("/2026-01"));
  await page.reload();
  await open("Accounts");
  await expect(page).toHaveURL(at(`/accounts/${robin.accountId}`));
  await open("Reports");
  await expect(page).toHaveURL(/report=net-worth/);

  // Another plan has its own places, and coming back finds this one's.
  await open("Accounts");
  const header = page.getByRole("banner");
  await header.getByRole("button", { name: robin.name }).click();
  await page.getByRole("menuitem", { name: jamie.name }).click();
  await expect(page).toHaveURL(new RegExp(`/plans/${jamie.id}/accounts$`));
  await header.getByRole("button", { name: jamie.name }).click();
  await page.getByRole("menuitem", { name: robin.name }).click();
  await expect(page).toHaveURL(at(`/accounts/${robin.accountId}`));

  // The open section's tab goes to its start, which is then where it was left.
  await open("Accounts");
  await expect(page).toHaveURL(at("/accounts"));
  await open("Plan");
  await expect(page).toHaveURL(at("/2026-01"));
  await open("Plan");
  await expect(page).toHaveURL(at(`/${today.slice(0, 7)}`));
  await open("Accounts");
  await expect(page).toHaveURL(at("/accounts"));
  await open("Plan");
  await expect(page).toHaveURL(at(`/${today.slice(0, 7)}`));
});

/** This month in an address, and the one after it. */
const month = today.slice(0, 7);
const next = addMonths(month, 1);

test("the months beside the open one load in the background, and after a change only once opened", async ({
  page,
  allot,
}) => {
  const plan = await allot.newPlan("Robin");
  const path = (m: string) => `/api/plans/${plan.id}/months/${m}`;
  const read = (m: string) => page.waitForResponse(`**${path(m)}`);
  const asked: string[] = [];
  page.on("request", (r) => asked.push(new URL(r.url()).pathname));
  const beside = [read(addMonths(month, -1)), read(next)];
  await page.goto(`/plans/${plan.id}/${month}`);
  await Promise.all(beside);

  // Their figures are there without a wait: nothing more can load.
  await page.route("**/api/plans/*/months/*", () => {});
  const waiting = page.getByRole("region", { name: "Waiting for a job" });
  await waiting.getByRole("link").nth(1).click();
  await expect(page).toHaveURL(`/plans/${plan.id}/${next}`);
  await expect(page.getByRole("button", { name: /^Groceries: \$0\.00 available/ })).toBeVisible();
  await page.goBack();
  await page.unroute("**/api/plans/*/months/*");
  // Coming back looks for the months beside it as well: past that, only the change can ask for any.
  await page.waitForTimeout(1000);

  asked.length = 0;
  const again = read(month);
  await page.getByRole("textbox", { name: "Assigned to Groceries" }).click();
  await page.keyboard.type("300");
  await page.keyboard.press("Enter");
  await (await again).finished();

  // Longer than the months beside take to be asked for.
  await page.waitForTimeout(1000);
  expect(asked.filter((p) => p.includes("/months/") && !p.includes("/assigned/"))).toEqual([path(month)]);

  await waiting.getByRole("link").nth(1).click();
  await expect(page).toHaveURL(`/plans/${plan.id}/${next}`);
  await expect(page.getByRole("button", { name: /^Groceries: \$300\.00 available/ })).toBeVisible();
  await expect(waiting.getByText("$700.00", { exact: true })).toBeVisible();
});
