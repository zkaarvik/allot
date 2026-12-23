import { expect, importStatement, test } from "./fixtures";

test("search and filter the register, with the search kept in the address", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Save-On-Foods", 42.99, plan.groceries);
  await allot.spend(plan, "Costco", 120, plan.groceries);
  await allot.spend(plan, "Earls Kitchen", 42.5, plan.diningOut);
  await importStatement(allot, plan);
  await page.clock.install();
  await page.goto(`/plans/${plan.id}/accounts`);

  const bar = page.getByRole("search", { name: "Transactions" });
  const list = page.getByRole("region", { name: "Transactions" });
  const rows = list.getByRole("listitem");
  const waiting = page.getByRole("region", { name: "To approve" });
  await expect(waiting).toBeVisible();

  // The list comes right after the search, which says what it didn't look at.
  await bar.getByRole("searchbox").fill("42");
  await expect(page.getByText("2 transactions match. 3 transactions to approve aren't included.")).toBeVisible();
  await expect(rows).toHaveCount(2);
  await expect(waiting).toBeHidden();

  await bar.getByRole("button", { name: "Filters", exact: true }).click();
  await bar.getByRole("button", { name: /^Categories/ }).click();
  await page.getByRole("dialog", { name: "Categories" }).getByText("Dining out").click();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Earls Kitchen");

  // The address brings the same search back.
  await page.reload();
  await expect(bar.getByRole("searchbox")).toHaveValue("42");
  await expect(bar.getByRole("button", { name: "Filters (1)" })).toBeVisible();
  await expect(rows).toHaveCount(1);

  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(bar.getByRole("searchbox")).toHaveValue("");

  // One letter waits for Enter.
  await bar.getByRole("searchbox").fill("z");
  await page.clock.runFor(800);
  await expect(waiting).toBeVisible();
  await expect(bar.getByRole("searchbox")).toHaveValue("z");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/^No transactions match/)).toBeVisible();
  await bar.getByRole("button", { name: "Empty the search" }).click();
  await expect(waiting).toBeVisible();
  await expect(list.getByText("Costco")).toBeVisible();

  await bar.getByRole("button", { name: "Filters", exact: true }).click();
  await bar.getByRole("textbox", { name: "Smallest amount" }).fill("100");
  await page.keyboard.press("Enter");
  // The starting balance is $1,000.00.
  await expect(rows).toHaveCount(2);
  await bar.getByRole("textbox", { name: "Largest amount" }).fill("500");
  await page.keyboard.press("Tab");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Costco");
});

test("searching is held back while a row has changes that aren't saved", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 120, plan.groceries);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);

  await page.getByRole("button", { name: /^Change Costco/ }).click();
  await page.getByRole("combobox", { name: "Payee" }).fill("Costco Wholesale");
  const search = page.getByRole("searchbox");
  await search.fill("telus");
  await expect(page.getByText("Save or cancel the changes to Costco first.")).toBeVisible();
  await expect(search).toHaveValue("");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Change Costco Wholesale/ })).toBeVisible();
  await search.fill("telus");
  await expect(page.getByText("No transactions match.")).toBeVisible();
  await page.getByRole("button", { name: "Empty the search" }).click();
  await expect(page.getByText("Costco Wholesale", { exact: true })).toBeVisible();
});
