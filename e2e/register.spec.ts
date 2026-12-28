/** The register's everyday tools (product plan §5.3): adding in place, payees, bulk edits, reconciling and scheduling. */
import { parseResponse } from "hono/client";
import { addDays } from "../src/domain/dates";
import { expect, importStatement, test, today } from "./fixtures";

test("add transactions in place, with a payee's last category filled in", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 120, plan.groceries);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  await page.getByRole("button", { name: "Add a transaction" }).click();
  const row = page.getByRole("form", { name: "Add a transaction" });
  await expect(row.getByRole("combobox", { name: "Payee" })).toBeFocused();

  await page.keyboard.type("cos");
  await page.getByRole("option", { name: "Costco" }).click();
  await expect(row.getByRole("combobox", { name: "Category" })).toHaveValue("Groceries");
  await row.getByRole("textbox", { name: "Amount" }).fill("35.10");
  await page.keyboard.press("Enter");

  const list = page.getByRole("region", { name: "Transactions" });
  await expect(list.getByText("−$35.10")).toBeVisible();
  // A fresh row is ready for the next one.
  await expect(row.getByRole("combobox", { name: "Payee" })).toBeFocused();
  await expect(row.getByRole("combobox", { name: "Payee" })).toHaveValue("");
  await page.keyboard.type("Earls");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(page.getByText("Add or cancel the new transaction first.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(row).toBeHidden();
});

test("split a transaction in its row, see its lines in the register, and change one of them", async ({
  page,
  allot,
}) => {
  const plan = await allot.newPlan("Robin");
  // A row can't be added before the categories are there: one typed until then was lost.
  let send = () => {};
  const sent = new Promise<void>((resolve) => (send = resolve));
  await page.route("**/api/plans/*/categories", async (route) => {
    await sent;
    await route.continue();
  });
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const add = page.getByRole("button", { name: "Add a transaction" });
  await expect(page.getByRole("heading", { name: "Chequing" })).toBeVisible();
  await expect(add).toBeDisabled();
  send();
  await add.click();
  const row = page.getByRole("form", { name: "Add a transaction" });
  await row.getByRole("combobox", { name: "Payee" }).fill("Costco");
  await row.getByRole("textbox", { name: "Amount" }).fill("100");
  await row.getByRole("button", { name: "Split" }).click();
  // By keyboard from here: each line's category, then its amount.
  await expect(row.getByRole("combobox", { name: "Category for line 1" })).toBeFocused();
  await page.keyboard.type("groc");
  await page.keyboard.press("Tab");
  await row.getByRole("textbox", { name: "Amount for line 1" }).fill("80");
  await expect(row.getByText("$20.00 left to split.")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(row.getByRole("alert")).toHaveText("The lines add up to $80.00, but the total is $100.00.");
  await row.getByRole("combobox", { name: "Category for line 2" }).fill("dining");
  await page.keyboard.press("Tab");
  await row.getByRole("textbox", { name: "Amount for line 2" }).fill("20");
  await expect(row.getByText("The lines add up to the total.")).toBeVisible();
  await page.keyboard.press("Enter");

  const list = page.getByRole("region", { name: "Transactions" });
  const lines = list.getByRole("list", { name: "Split of Costco" }).getByRole("listitem");
  await expect(lines).toHaveCount(2);
  await expect(lines.nth(0)).toContainText("Groceries");
  await expect(lines.nth(0)).toContainText("−$80.00");
  await expect(lines.nth(1)).toContainText("Dining out");
  await expect(page.getByRole("dialog")).toBeHidden();
  // The fresh row for the next one isn't a split.
  await expect(row.getByRole("group", { name: "Split across categories" })).toBeHidden();

  // One added above the split moves it down whole, with its lines clear of the row below. The page is loaded again
  // first, with a row over the split, so that every row's height is known by then.
  const addAbove = async (payee: string, amount: string) => {
    await row.getByRole("combobox", { name: "Payee" }).fill(payee);
    await row.getByRole("textbox", { name: "Amount" }).fill(amount);
    await page.keyboard.press("Enter");
    await expect(list.getByText(`−$${amount}.00`)).toBeVisible();
  };
  await addAbove("Earls", "5");
  await page.reload();
  await expect(lines).toHaveCount(2);
  await page.getByRole("button", { name: "Add a transaction" }).click();
  await addAbove("Novus", "6");
  const splitRow = list.locator("[data-register]").filter({ hasText: "Costco" });
  const below = list.locator("[data-register]").filter({ hasText: "Starting balance" });
  await expect
    .poll(async () => {
      const [split, next] = [await splitRow.boundingBox(), await below.boundingBox()];
      return Math.abs(next!.y - (split!.y + split!.height));
    })
    .toBeLessThan(1);
  await page.keyboard.press("Escape");

  // Clicking a line's amount opens the row with the cursor there.
  await lines.nth(1).getByText("−$20.00").click();
  const change = page.getByRole("form", { name: "Change Costco" });
  await expect(change.getByRole("textbox", { name: "Amount for line 2" })).toBeFocused();
  await page.keyboard.type("25");
  await change.getByRole("textbox", { name: "Total" }).fill("105");
  await page.keyboard.press("Enter");
  await expect(change).toBeHidden();
  await expect(lines.nth(1)).toContainText("−$25.00");
  await expect(list.getByText("−$105.00")).toBeVisible();

  // Back to one category.
  await lines.nth(0).getByText("Groceries").click();
  // Its categories are listed at once. Tab goes on without choosing another.
  await expect(page.getByRole("option", { name: /Groceries/ })).toBeVisible();
  await page.keyboard.press("Tab");
  await change.getByRole("button", { name: "Use one category" }).click();
  // The one category's list opens too, on the first line's.
  await expect(change.getByRole("combobox", { name: "Category", includeHidden: true })).toHaveValue("Groceries");
  await page.keyboard.press("Tab");
  await change.getByRole("button", { name: "Save" }).click();
  await expect(lines).toHaveCount(0);
  await expect(list.getByText("Groceries")).toBeVisible();
});

test("saving a transaction keeps what someone else changed in it meanwhile", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Corner shop", 8, plan.groceries);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const list = page.getByRole("region", { name: "Transactions" });
  await list.getByText("Corner shop").click();
  const row = page.getByRole("form", { name: "Change Corner shop" });
  await expect(row).toBeVisible();

  const param = { planId: plan.id };
  const { transactions } = await parseResponse(allot.planApi.transactions.$get({ param, query: {} }));
  const { id, accountId, date, payee, lines } = transactions.find((t) => t.payee === "Corner shop")!;
  await parseResponse(
    allot.planApi.transactions[":transactionId"].$put({
      param: { ...param, transactionId: id },
      json: { accountId, date, payee, lines: [{ id: lines[0]!.id, categoryId: plan.diningOut, amount: -12_50 }] },
    }),
  );

  await row.getByRole("textbox", { name: "Memo" }).fill("Snacks");
  await page.keyboard.press("Enter");
  await expect(row).toBeHidden();
  await expect(list.getByText("Snacks")).toBeVisible();
  await expect(list.getByText("−$12.50")).toBeVisible();
  await expect(list.getByText("Dining out")).toBeVisible();
});

test("change several transactions at once, and undo it", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  for (const payee of ["Aritzia", "Best Buy", "Costco"]) await allot.spend(plan, payee, 10, plan.groceries);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const list = page.getByRole("region", { name: "Transactions" });
  await list.getByRole("checkbox", { name: /^Select Costco/ }).click();
  await list.getByRole("checkbox", { name: /^Select Aritzia/ }).click({ modifiers: ["Shift"] });
  const bar = page.getByRole("region", { name: "Selected transactions" });
  await expect(bar).toContainText("3 transactions, −$30.00");

  await bar.getByRole("button", { name: "Change category" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Category" }).fill("dining");
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(list.getByText("Dining out")).toHaveCount(3);
  await expect(bar).toBeHidden();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(list.getByText("Groceries")).toHaveCount(3);

  await list.getByRole("checkbox", { name: "Select every transaction shown" }).click();
  await bar.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("No transactions yet")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(list.getByText("Costco")).toBeVisible();
});

test("reconcile an account, with an adjustment for what's left over", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 120, plan.groceries);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  await page.getByRole("button", { name: "Reconcile the account" }).click();
  const dialog = page.getByRole("dialog", { name: "Reconcile Chequing" });
  await dialog.getByRole("textbox", { name: "Balance from the bank" }).fill("876.80");
  await expect(dialog.getByText("−$123.20", { exact: true })).toBeVisible();
  // The purchase is on the statement.
  await dialog.getByRole("button", { name: /^Cleared: Costco/ }).click();
  await expect(dialog.getByText("−$3.20", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Adjust and reconcile" }).click();
  await expect(dialog).toBeHidden();

  const list = page.getByRole("region", { name: "Transactions" });
  const reconciled = list.getByRole("button", { name: /^Reconciled/ });
  await expect(reconciled).toHaveCount(3);
  await expect(list.getByText("Balance adjustment")).toBeVisible();
  await expect(page.getByText(/Reconciled \w+ \d+\./)).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(reconciled).toHaveCount(0);
  await expect(list.getByText("Balance adjustment")).toHaveCount(0);
});

test("Ctrl-Z steps back through changes, waiting for one that's being saved", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 120, plan.groceries);
  await allot.spend(plan, "Walmart", 30, plan.groceries);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const list = page.getByRole("region", { name: "Transactions" });
  const costco = list.getByRole("button", { name: /^Cleared: Costco/ });
  const walmart = list.getByRole("button", { name: /^Cleared: Walmart/ });
  await costco.click();
  // It can be seen on the row, so there's no message with a button.
  await expect(page.getByRole("status").getByText(/Costco.* as cleared/)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);

  let save = () => {};
  const held = new Promise<void>((resolve) => (save = resolve));
  let undone = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/undo")) undone++;
  });
  await page.route(`**/api/plans/${plan.id}/transactions/*/cleared`, async (route) => {
    await held;
    await route.continue();
  });
  await walmart.click();
  await expect(walmart).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+z");
  expect(undone).toBe(0);
  save();
  await expect(page.getByRole("status").getByText(/^Undid .*Walmart/)).toBeVisible();
  await expect(walmart).toHaveAttribute("aria-pressed", "false");
  await expect(costco).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("Control+z");
  await expect(costco).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Control+z");
  await expect(page.getByText("Nothing left to undo.")).toBeVisible();
});

test("Ctrl-Shift-Z redoes what was undone, until there's a new change", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 120, plan.groceries);
  await allot.spend(plan, "Walmart", 30, plan.groceries);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const list = page.getByRole("region", { name: "Transactions" });
  const costco = list.getByRole("button", { name: /^Cleared: Costco/ });
  const walmart = list.getByRole("button", { name: /^Cleared: Walmart/ });
  const status = page.getByRole("status");
  await costco.click();
  await expect(status.getByText(/Costco.* as cleared/)).toHaveCount(1);
  await walmart.click();
  await expect(status.getByText(/Walmart.* as cleared/)).toHaveCount(1);

  // Pressed one after another, each waits for the one before.
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect(costco).toHaveAttribute("aria-pressed", "false");
  await expect(walmart).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Control+Shift+z");
  await expect(status.getByText(/^Redid .*Costco/)).toBeVisible();
  await expect(costco).toHaveAttribute("aria-pressed", "true");
  await expect(walmart).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Control+Shift+z");
  await expect(walmart).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+Shift+z");
  await expect(page.getByText("Nothing to redo.")).toBeVisible();

  // What was redone can be undone, and a new change leaves nothing to redo.
  await page.keyboard.press("Control+z");
  await expect(walmart).toHaveAttribute("aria-pressed", "false");
  await costco.click();
  await expect(status.getByText(/Costco.* as not cleared/)).toHaveCount(1);
  await page.keyboard.press("Control+Shift+z");
  await expect(page.getByText("Nothing to redo.")).toBeVisible();
  await expect(walmart).toHaveAttribute("aria-pressed", "false");

  // In Activity, an undo and its redo leave no rows of their own.
  await page.goto(`/plans/${plan.id}/activity`);
  await expect(page.getByText(/Walmart.* as cleared/)).toHaveCount(1);
  await expect(page.getByText(/Redid|Undid/)).toHaveCount(0);
});

test("a right click on a transaction changes it, or every ticked one", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  for (const payee of ["Aritzia", "Best Buy", "Costco"]) await allot.spend(plan, payee, 10, plan.groceries);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const list = page.getByRole("region", { name: "Transactions" });
  const costco = list.getByRole("listitem").filter({ hasText: "Costco" });
  const choose = async (item: string) => {
    await costco.getByText("−$10.00").click({ button: "right" });
    await page.getByRole("menuitem", { name: item, exact: true }).click();
  };

  // In its row, ready to type in.
  await choose("Change category");
  await expect(page.getByRole("combobox", { name: "Category" })).toBeFocused();
  await page.keyboard.type("dining");
  await page.getByRole("option", { name: /Dining out/ }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(costco.getByText("Dining out")).toBeVisible();
  await choose("Edit");
  await expect(page.getByRole("combobox", { name: "Payee" })).toBeFocused();
  await page.getByRole("button", { name: "Cancel" }).click();
  await choose("More details");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

  await choose("Mark as cleared");
  await expect(costco.getByRole("button", { name: /^Cleared: Costco/ })).toHaveAttribute("aria-pressed", "true");

  // Only this one, though another is ticked.
  await list.getByRole("checkbox", { name: /^Select Aritzia/ }).click();
  await choose("Delete");
  await expect(costco).toHaveCount(0);
  await expect(list.getByText("Aritzia")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(costco).toHaveCount(1);

  // Every ticked one, from one of them. A mark shows before it's saved, and leaves them ticked.
  await list.getByRole("checkbox", { name: /^Select Costco/ }).click();
  const bar = page.getByRole("region", { name: "Selected transactions" });
  const marked = list.getByRole("button", { name: /^Cleared: (Costco|Aritzia)/, pressed: true });
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/transactions/bulk", async (route) => {
    await held;
    await route.continue();
  });
  await choose("Cleared");
  await expect(marked).toHaveCount(2);
  await expect(bar.getByRole("button", { name: "Delete" })).toBeEnabled();
  answer();
  await expect(page.getByRole("status").filter({ hasText: "as cleared" })).toBeVisible();
  await page.unroute("**/transactions/bulk");
  await expect(bar).toContainText("2 transactions");
  await choose("Not cleared");
  await expect(marked).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Marked 2 transactions as not cleared" })).toBeVisible();
  await expect(bar).toContainText("2 transactions");
  await choose("Delete");
  await expect(costco).toHaveCount(0);
  await expect(list.getByText("Aritzia")).toHaveCount(0);
  await expect(list.getByText("Best Buy")).toBeVisible();
});

test("schedule a transaction, change it, and enter it early", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  await page.getByRole("button", { name: "Add a transaction" }).click();
  await page.getByRole("button", { name: "More details" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Payee" }).fill("Hollyburn");
  await dialog.getByLabel("Date").fill(addDays(today, 10));
  await dialog.getByRole("textbox", { name: "Amount" }).fill("1800");
  await dialog.getByRole("button", { name: /Repeat/ }).click();
  await page.getByRole("option", { name: "Every month" }).click();
  await dialog.getByRole("button", { name: "Schedule" }).click();
  await expect(dialog).toBeHidden();

  const upcoming = page.getByRole("region", { name: "Upcoming" });
  await upcoming.getByRole("button", { name: /1 upcoming/ }).click();
  await expect(upcoming.getByRole("listitem")).toContainText("Every month");
  const list = page.getByRole("region", { name: "Transactions" });
  await expect(list.getByText("Hollyburn")).toHaveCount(0);

  await upcoming.getByRole("button", { name: /^Options for Hollyburn/ }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await dialog.getByRole("textbox", { name: "Amount" }).fill("1850");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(upcoming.getByText("−$1,850.00")).toBeVisible();

  // A right click on the row opens the same menu.
  await upcoming.getByRole("listitem").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Enter now" }).click();
  await expect(list.getByText("Hollyburn")).toBeVisible();
  await expect(upcoming.getByRole("listitem")).toHaveCount(1);
});

test("link an account to a bank from its own register", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const header = page.getByRole("region", { name: "Chequing", exact: true });
  await header.getByRole("button", { name: "Link a bank" }).click();
  const dialog = page.getByRole("dialog", { name: "Link Chequing to a bank" });
  await dialog.getByRole("button", { name: "Scotiabank", exact: true }).click();
  // The bank's chequing account is set to feed this one, not a new one.
  await expect(dialog.getByRole("button", { name: /Transactions go to$/ })).toHaveText("Chequing");
  await dialog.getByRole("button", { name: "Link 1 account" }).click();
  await expect(dialog).toBeHidden();
  await expect(header.getByText(/ at Scotiabank\. Synced/)).toBeVisible();
  await expect(header.getByText("At the bank")).toBeVisible();

  await header.getByRole("button", { name: "Change link" }).click();
  await page.getByRole("menuitem", { name: "Unlink" }).click();
  await expect(header.getByRole("button", { name: "Link a bank" })).toBeVisible();
});

test("the keyboard marks transactions cleared, one after another", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  for (const [n, payee] of ["Costco", "Earls", "Hydro"].entries())
    await allot.spend(plan, payee, n + 1, plan.groceries);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const list = page.getByRole("region", { name: "Transactions" });
  const row = (payee: string) => list.getByRole("button", { name: new RegExp(`^Change ${payee}`) });
  const cleared = (payee: string) => list.getByRole("button", { name: new RegExp(`^(Cleared|Reconciled): ${payee}`) });

  await list.getByRole("button", { name: "Shortcuts" }).click();
  await expect(list.locator("kbd", { hasText: /^L$/ })).toBeVisible();
  await list.getByRole("button", { name: "Hide shortcuts" }).click();
  await expect(list.locator("kbd")).toHaveCount(0);

  await row("Hydro").focus();
  await page.keyboard.press("l");
  await expect(cleared("Hydro")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("l");
  await expect(cleared("Hydro")).toHaveAttribute("aria-pressed", "false");

  // With only those not cleared shown, each one goes as it's marked, and the next takes the focus.
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}?status=uncleared`);
  await expect(page.getByText("3 transactions match.")).toBeVisible();
  await page.keyboard.press("j");
  await expect(row("Hydro")).toBeFocused();
  await page.keyboard.press("l");
  await expect(row("Hydro")).toHaveCount(0);
  await expect(row("Earls")).toBeFocused();
  await page.keyboard.press("l");
  await expect(row("Costco")).toBeFocused();

  // One reconciled elsewhere while it shows here as only cleared keeps its mark, and then shows it.
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  await expect(cleared("Hydro")).toHaveAttribute("aria-pressed", "true");
  await expect(cleared("Earls")).toHaveAttribute("aria-pressed", "true");
  const { clearedBalance } = (await parseResponse(allot.planApi.accounts.$get({ param: { planId: plan.id } })))
    .accounts[0]!;
  await parseResponse(
    allot.planApi.accounts[":accountId"].reconcile.$post({
      param: { planId: plan.id, accountId: plan.accountId },
      json: { balance: clearedBalance, clearedBalance },
    }),
  );
  await row("Hydro").focus();
  await page.keyboard.press("l");
  await expect(cleared("Hydro")).toHaveAttribute("aria-label", /^Reconciled/);
  await expect(cleared("Hydro")).toHaveAttribute("aria-pressed", "true");

  // So does one that shows as reconciled.
  await page.keyboard.press("l");
  await expect(cleared("Hydro")).toHaveAttribute("aria-label", /^Reconciled/);
  await expect(cleared("Hydro")).toHaveAttribute("aria-pressed", "true");
});

test("a row opened before the categories are there waits for them, so none typed is lost", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 75, plan.groceries);
  await importStatement(allot, plan);
  let send = () => {};
  await page.route("**/api/plans/*/categories", async (route) => {
    await new Promise<void>((resolve) => (send = resolve));
    await route.continue();
  });

  for (const [list, payee] of [
    ["register", "Costco"],
    ["approve", "Starbucks"],
  ] as const) {
    const asked = page.waitForRequest("**/api/plans/*/categories");
    await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
    await asked;
    const row = page.locator(`[data-${list}]`).filter({ hasText: new RegExp(payee, "i") });
    const button = row.getByRole("button").first();
    await button.focus();
    await page.keyboard.press("c");
    // Shortcuts wait too: this would move to another row.
    await page.keyboard.press("j");
    await expect(button).toBeFocused();
    const form = page.getByRole("form", { name: new RegExp(`^Change ${payee}`, "i") });
    await expect(form).toHaveCount(0);

    send();
    const category = form.getByRole("combobox", { name: "Category" });
    await expect(category).toBeFocused();
    await page.keyboard.type("dining");
    await page.keyboard.press("Tab");
    await expect(category).toHaveValue("Dining out");
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
  }
});
