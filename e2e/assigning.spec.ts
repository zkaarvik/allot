import { parseResponse } from "hono/client";
import { expect, test } from "./fixtures";

test("give money a job, add to it, and cover an overspent category", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Earls Kitchen", 40, plan.diningOut);
  await parseResponse(
    allot.planApi.categories[":categoryId"].$patch({
      param: { planId: plan.id, categoryId: plan.groceries },
      json: { monthlyTarget: 1000_00 },
    }),
  );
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

  // The target's action is offered, as enough money is waiting, and the category says what's missing.
  await expect(coin.getByRole("button", { name: "Assign $650.00 to reach 1 target" })).toBeVisible();
  await expect(page.getByText("$650.00 under target")).toBeVisible();

  // Cover the overspent category from Groceries.
  await page.getByRole("button", { name: /^Dining out: −\$40\.00 available/ }).click();
  await page
    .getByRole("dialog", { name: "Cover Dining out" })
    .getByRole("option", { name: /Groceries/ })
    .click();
  await expect(page.getByRole("button", { name: /^Dining out: \$0\.00 available/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Groceries: \$310\.00 available/ })).toBeVisible();

  await page.reload();
  await expect(groceries).toHaveValue("$310.00");
  await expect(coin.getByText("$650.00", { exact: true })).toBeVisible();
});

test("undo and redo show at once, and go back when they're refused", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await page.goto(`/plans/${plan.id}`);
  const waiting = page.getByRole("region", { name: "Waiting for a job" });
  const groceries = page.getByRole("textbox", { name: "Assigned to Groceries" });
  const assign = async (typed: string, shown: string) => {
    const saved = page.waitForResponse((r) => r.request().method() === "PUT");
    await groceries.click();
    await page.keyboard.type(typed);
    await page.keyboard.press("Enter");
    await expect(groceries).toHaveValue(shown);
    expect((await saved).ok()).toBe(true);
  };
  await assign("300", "$300.00");
  await assign("+50", "$350.00");

  // The server hasn't answered while these are checked.
  let answer = () => {};
  const held = "**/api/plans/*/activity/*/*";
  await page.route(held, async (route) => {
    await new Promise<void>((resolve) => (answer = resolve));
    await route.continue();
  });
  const asked = (what: string) => page.waitForRequest((r) => r.url().endsWith(`/${what}`));
  const answered = (what: string) => page.waitForResponse((r) => r.url().endsWith(`/${what}`));

  for (const [keys, what, assigned, left] of [
    ["Control+z", "undo", "$300.00", "$700.00"],
    ["Control+z", "undo", "$0.00", "$1,000.00"],
    ["Control+Shift+z", "redo", "$300.00", "$700.00"],
  ] as const) {
    const [sent, done] = [asked(what), answered(what)];
    await page.keyboard.press(keys);
    await sent;
    await expect(groceries).toHaveValue(assigned);
    await expect(waiting.getByText(left, { exact: true })).toBeVisible();
    answer();
    expect((await done).ok()).toBe(true);
    await expect(groceries).toHaveValue(assigned);
  }
  await page.unroute(held);

  await page.route(held, (route) =>
    route.fulfill({ status: 409, json: { error: { code: "undo_conflict", message: "Something changed since." } } }),
  );
  await page.keyboard.press("Control+z");
  await expect(page.getByText("Something changed since.")).toBeVisible();
  await expect(groceries).toHaveValue("$300.00");
  await expect(waiting.getByText("$700.00", { exact: true })).toBeVisible();
});

test("a category's details open beside the plan, follow the category being worked on, and stay from month to month", async ({
  page,
  allot,
}) => {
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
});
