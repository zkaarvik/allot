import { parseResponse } from "hono/client";
import type { Locator, Page } from "playwright/test";
import { expect, followLoading, importStatement, pairedPlans, test, today } from "./fixtures";

/** A finger dragged sideways across the middle of an element. */
async function swipe(page: Page, target: Locator, dx: number) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const touch = await page.context().newCDPSession(page);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let step = 1; step <= 8; step++)
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * step) / 8, y }] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test("the daily approving on a phone: swipe to approve, and choose a category", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await importStatement(allot, plan);

  await page.goto(`/plans/${plan.id}/accounts`);
  await page.getByRole("link", { name: /^Chequing/ }).tap();
  const waiting = page.getByRole("region", { name: "To approve" });
  await expect(waiting.getByRole("heading", { name: "3 transactions to approve" })).toBeVisible();

  // Right approves.
  const ready = waiting.getByRole("listitem").filter({ hasText: "Save On Foods" });
  await swipe(page, ready.first(), 170);
  await expect(waiting.getByRole("heading", { name: "2 transactions to approve" })).toBeVisible();

  // Left opens the details, where one button saves a change and approves.
  await swipe(page, ready.first(), -170);
  const details = page.getByRole("dialog");
  await details.getByRole("textbox", { name: "Memo" }).fill("For the weekend");
  await details.getByRole("button", { name: "Save and approve" }).tap();
  await expect(waiting.getByRole("heading", { name: "1 transaction to approve" })).toBeVisible();
  await expect(details).toBeHidden();

  // Without a category, right asks for one. Choosing only marks it, so another can be chosen before approving.
  await swipe(page, waiting.getByRole("listitem").first(), 170);
  const approve = details.getByRole("button", { name: "Save and approve" });
  await expect(approve).toBeDisabled();
  await details.getByRole("button", { name: /^Groceries/ }).tap();
  await details.getByRole("button", { name: /^Dining out/ }).tap();
  await expect(details.getByRole("status")).toHaveText("Dining out");
  await approve.tap();
  await expect(waiting).toBeHidden();

  const { transactions } = await parseResponse(
    allot.planApi.transactions.$get({ param: { planId: plan.id }, query: {} }),
  );
  expect(transactions.filter((t) => t.needsReview)).toEqual([]);
  expect(transactions.map((t) => t.memo)).toContain("For the weekend");

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Plan" }).tap();
  await expect(page.getByRole("button", { name: /^Dining out: −\$6\.25 available/ })).toBeVisible();
});

test("a category can be saved without approving, and approved later", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await importStatement(allot, plan);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const waiting = page.getByRole("region", { name: "To approve" });
  const row = waiting.getByRole("listitem").filter({ hasText: "Needs a category" }).first();
  const payee = (await row.getByRole("button").first().innerText()).split("\n")[0]!;
  await row.getByRole("button", { name: /^Categorize/ }).tap();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: /^Dining out/ }).tap();
  await sheet.getByRole("button", { name: "Save", exact: true }).tap();
  await expect(sheet).toBeHidden();

  // It still waits, with its category, and its button approves it now.
  const saved = waiting.getByRole("listitem").filter({ hasText: payee }).filter({ hasText: "Dining out" }).first();
  await expect(saved).toBeVisible();
  await expect(waiting.getByRole("heading", { name: "3 transactions to approve" })).toBeVisible();
  await saved.getByRole("button", { name: /^Approve/ }).tap();
  await expect(waiting.getByRole("heading", { name: "2 transactions to approve" })).toBeVisible();
});

test("the details of one to approve can be saved without approving", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await importStatement(allot, plan);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const waiting = page.getByRole("region", { name: "To approve" });
  const row = waiting.getByRole("listitem").filter({ hasText: "Save On Foods" }).first();
  await row.getByRole("button").first().tap();
  const details = page.getByRole("dialog");
  await details.getByRole("textbox", { name: "Memo" }).fill("For the weekend");
  await details.getByRole("button", { name: "Save", exact: true }).tap();
  await expect(details).toBeHidden();
  await expect(waiting.getByRole("heading", { name: "3 transactions to approve" })).toBeVisible();

  const { transactions } = await parseResponse(allot.planApi.approvals.$get({ param: { planId: plan.id }, query: {} }));
  const saved = transactions.filter((t) => t.memo === "For the weekend");
  expect(saved).toHaveLength(1);
  // The suggested category it opened with was saved too.
  expect(saved[0]!.lines[0]!.categoryId).toBe(plan.groceries);
});

test("a transaction is marked cleared from its row: with the tick, or a swipe right", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 20, plan.groceries);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const row = page.getByRole("region", { name: "Transactions" }).getByRole("listitem").filter({ hasText: "Costco" });
  const cleared = row.getByRole("button", { name: /^Cleared: Costco/ });
  const stored = async () => {
    const { transactions } = await parseResponse(
      allot.planApi.transactions.$get({ param: { planId: plan.id }, query: {} }),
    );
    return transactions.find((t) => t.payee === "Costco")!.cleared;
  };
  await expect(cleared).toHaveAttribute("aria-pressed", "false");

  await cleared.tap();
  await expect(cleared).toHaveAttribute("aria-pressed", "true");
  await expect.poll(stored).toBe("cleared");

  // Right switches it, either way, without opening the details.
  await swipe(page, row, 170);
  await expect(cleared).toHaveAttribute("aria-pressed", "false");
  await expect.poll(stored).toBe("uncleared");
  await swipe(page, row, 170);
  await expect(cleared).toHaveAttribute("aria-pressed", "true");
  await expect.poll(stored).toBe("cleared");
  await expect(page.getByRole("dialog")).toBeHidden();

  // Left opens the details, as it does for one waiting to be approved.
  await swipe(page, row, -170);
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("add a transaction at the till: the amount first, in the account used last", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await parseResponse(
    allot.planApi.accounts.$post({
      param: { planId: plan.id },
      json: { name: "Visa", kind: "credit_card", startingBalance: 0, date: today },
    }),
  );
  await page.goto(`/plans/${plan.id}/accounts`);

  await page.getByRole("button", { name: "Add a transaction" }).tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("textbox", { name: "Amount" })).toBeFocused();
  await page.keyboard.type("12.50");
  await dialog.getByRole("combobox", { name: "Payee" }).fill("Earls Kitchen");
  await dialog.getByRole("button", { name: /Account/ }).tap();
  await page.getByRole("option", { name: "Visa" }).tap();
  await dialog.getByRole("button", { name: "Add", exact: true }).tap();
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: "Add a transaction" }).tap();
  await expect(dialog.getByRole("button", { name: /Account/ })).toContainText("Visa");
});

test("a transaction is shared with a tick, as it's added or later", async ({ page, allot }) => {
  const { mine: plan } = await pairedPlans(allot);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  await page.getByRole("button", { name: "Add a transaction" }).tap();
  const sheet = page.getByRole("dialog");
  const shared = sheet.getByRole("checkbox", { name: "Shared with Jamie" });
  await page.keyboard.type("12.50");
  await sheet.getByRole("combobox", { name: "Payee" }).fill("Earls Kitchen");
  await sheet.getByText("Shared with Jamie").tap();
  await expect(shared).toBeChecked();
  await sheet.getByRole("button", { name: "Add", exact: true }).tap();
  await expect(sheet).toBeHidden();
  const row = page
    .getByRole("region", { name: "Transactions" })
    .getByRole("listitem")
    .filter({ hasText: "Earls Kitchen" });
  await expect(row).toContainText("Shared");

  await row.getByRole("button", { name: /^Earls Kitchen/ }).tap();
  await expect(shared).toBeChecked();
  await sheet.getByText("Shared with Jamie").tap();
  await sheet.getByRole("button", { name: "Save", exact: true }).tap();
  await expect(sheet).toBeHidden();
  await expect(row).not.toContainText("Shared");
});

test("a transaction can be added from any screen, with its category from a sheet", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await page.goto(`/plans/${plan.id}`);
  await page.getByRole("button", { name: "Add a transaction" }).tap();
  await page.keyboard.type("12.50");
  const form = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Amount" }) });
  await form.getByRole("combobox", { name: "Payee" }).fill("Save-On-Foods");
  await form.getByRole("button", { name: /^Category/ }).tap();
  const categories = page.getByRole("dialog", { name: "Choose a category" });
  // Enter chooses the first match, and leaves the transaction to be finished.
  await categories.getByRole("searchbox").fill("groc");
  await page.keyboard.press("Enter");
  await expect(categories).toBeHidden();
  await form.getByRole("button", { name: "Add", exact: true }).tap();
  await expect(form).toBeHidden();
  await expect(page.getByRole("button", { name: /^Groceries: −\$12\.50 available/ })).toBeVisible();

  // Covering it, from its details.
  await page.getByRole("button", { name: "Groceries", exact: true }).tap();
  await page.getByRole("dialog").getByRole("button", { name: "Cover", exact: true }).tap();
  await page
    .getByRole("dialog", { name: "Cover Groceries" })
    .getByRole("option", { name: /^Waiting for a job/ })
    .tap();
  await page.getByRole("button", { name: "Close the details" }).tap();
  await expect(page.getByRole("button", { name: /^Groceries: \$0\.00 available/ })).toBeVisible();
});

test("a search from the list of accounts looks in all of them", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 20, plan.groceries);
  await allot.spend(plan, "Earls Kitchen", 30, plan.diningOut);
  await page.goto(`/plans/${plan.id}/accounts`);
  await page.getByRole("searchbox", { name: "Search the transactions" }).fill("costco");
  await page.keyboard.press("Enter");
  await expect(page.getByText("1 transaction matches.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Costco/ })).toBeVisible();
});

test("every screen fits a phone's width", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await importStatement(allot, plan);
  const settled = followLoading(page);
  for (const path of [
    "",
    "/accounts",
    "/accounts?view=all",
    `/accounts/${plan.accountId}`,
    "/settle",
    "/reports",
    "/activity",
    "/connections",
    "/settings",
    "/settings/plan",
    "/settings/shared-expenses",
    "/settings/household",
    "/settings/backups",
  ]) {
    await page.goto(`/plans/${plan.id}${path}`);
    await expect(page.getByRole("heading").first()).toBeVisible();
    // What loads after the heading can be wider.
    await settled();
    const [content, screen] = await page.evaluate<[number, number]>(
      "[document.documentElement.scrollWidth, document.documentElement.clientWidth]",
    );
    expect(content, `the width of ${path || "the plan"}`).toBeLessThanOrEqual(screen);
  }
});

test("an everyday change has Undo in its message, as there's no Ctrl-Z", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await page.goto(`/plans/${plan.id}`);
  const groceries = page.getByRole("textbox", { name: "Assigned to Groceries" });
  await groceries.fill("300");
  await page.keyboard.press("Enter");
  await expect(groceries).toHaveValue("$300.00");
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await expect(groceries).toHaveValue("$0.00");
});

test("every report can be chosen on a phone, for any dates", async ({ page, allot }) => {
  const settled = followLoading(page);
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 75, plan.groceries);
  await page.goto(`/plans/${plan.id}`);
  await page.getByRole("link", { name: "Reports" }).tap();
  await expect(page.getByRole("list", { name: "Spending by category" })).toContainText("Groceries");

  const filters = page.getByRole("group", { name: "Filters" });
  await filters.getByRole("button", { name: /Dates$/ }).tap();
  await page.getByRole("option", { name: "Last 12 months" }).tap();
  await expect(page).toHaveURL(/range=12-months/);

  for (const name of ["What changed", "Over time", "Income", "Income vs spending", "Net worth"]) {
    await filters.getByRole("button", { name: /Report$/ }).tap();
    await page.getByRole("option", { name, exact: true }).tap();
    await expect(page.getByRole("region", { name, exact: true })).toBeVisible();
    await settled();
    const [content, screen] = await page.evaluate<[number, number]>(
      "[document.documentElement.scrollWidth, document.documentElement.clientWidth]",
    );
    expect(content, `the width of ${name}`).toBeLessThanOrEqual(screen);
  }
  await expect(page.getByRole("region", { name: "Net worth: by month" })).toBeVisible();

  await filters.getByRole("button", { name: /Dates$/ }).tap();
  await page.getByRole("option", { name: "Custom" }).tap();
  await expect(filters.getByLabel("From")).toBeVisible();
  await expect(filters.getByLabel("To", { exact: true })).toBeVisible();
});

test("long amounts fit on a phone, in columns as wide in every row", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await page.goto(`/plans/${plan.id}`);
  const groceries = page.getByRole("textbox", { name: "Assigned to Groceries" });
  const dining = page.getByRole("textbox", { name: "Assigned to Dining out" });
  const slot = (name: string) => page.getByRole("button", { name: new RegExp(`^${name}: .* available`) });
  await expect(groceries).toHaveValue("$0.00");
  expect((await groceries.boundingBox())!.width).toBe(90);

  await groceries.tap();
  await page.keyboard.type("123456.78");
  await page.keyboard.press("Enter");
  await expect(groceries).toHaveValue("$123,456.78");
  await expect(slot("Groceries")).toContainText("$123,456.78");

  const [field, other] = [(await groceries.boundingBox())!, (await dining.boundingBox())!];
  expect(field.width).toBeGreaterThan(90);
  expect(other).toMatchObject({ x: field.x, width: field.width });
  const [content, room] = await page.evaluate<[number, number]>(
    `(({ scrollWidth, clientWidth }) => [scrollWidth, clientWidth])(document.querySelector('[aria-label="Assigned to Groceries"]'))`,
  );
  expect(content).toBeLessThanOrEqual(room);

  const [pill, otherPill] = [(await slot("Groceries").boundingBox())!, (await slot("Dining out").boundingBox())!];
  expect(otherPill).toMatchObject({ x: pill.x, width: pill.width });
  const amount = (await slot("Groceries").getByText("$123,456", { exact: true }).boundingBox())!;
  expect(amount.x).toBeGreaterThan(pill.x);
});
