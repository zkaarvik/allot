import { parseResponse } from "hono/client";
import { addDays } from "../src/domain/dates";
import { parseOfx } from "../src/domain/bank/file";
import { type Allot, expect, importStatement, shopBefore, statement, test, type TestPlan, today } from "./fixtures";

test("import a bank file, then approve what it brought", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await shopBefore(allot, plan);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);

  await page.getByRole("button", { name: "Change account" }).click();
  await page.getByRole("menuitem", { name: "Import a bank file" }).click();
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "chequing.ofx", mimeType: "application/x-ofx", buffer: Buffer.from(statement) });
  await page.getByRole("button", { name: "Import 3 transactions" }).click();

  const waiting = page.getByRole("region", { name: "To approve" });
  await expect(waiting.getByRole("heading", { name: "3 transactions to approve" })).toBeVisible();

  // These two have a suggested category, so they're ready.
  await waiting.getByRole("button", { name: "Approve 2 transactions" }).click();
  await expect(waiting.getByRole("heading", { name: "1 transaction to approve" })).toBeVisible();

  // Undo puts both back, once the message is about approving instead of the import.
  await page.getByRole("status").filter({ hasText: "Approved" }).getByRole("button", { name: "Undo" }).click();
  await expect(waiting.getByRole("heading", { name: "3 transactions to approve" })).toBeVisible();
  await waiting.getByRole("button", { name: "Approve 2 transactions" }).click();

  // The last one can't be approved until it has a category.
  await expect(waiting.getByRole("heading", { name: "1 transaction to approve" })).toBeVisible();
  await expect(waiting.getByRole("button", { name: /^Approve Starbucks/ })).toHaveCount(0);
  await waiting.getByRole("listitem").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Approve" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Change category" }).click();
  // The list is open already, with what each has available.
  await expect(page.getByRole("option", { name: /Dining out/ })).toContainText("$0.00 available");
  await waiting.getByRole("combobox", { name: "Category" }).fill("dining");
  await page.getByRole("option", { name: /Dining out/ }).click();
  await waiting.getByRole("button", { name: "Save and approve" }).click();
  await expect(waiting).toBeHidden();

  // 1,000.00 less 42.17, 6.25 and 18.40.
  await expect(page.getByText("$933.18").first()).toBeVisible();
  await page.goto(`/plans/${plan.id}`);
  await expect(page.getByRole("button", { name: /^Groceries: −\$60\.57 available/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Dining out: −\$6\.25 available/ })).toBeVisible();
});

/** Feeds the plan's account from the made-up bank, and answers a transit card's top-up, which is always the same amount. */
async function topUpFromBank(allot: Allot, plan: TestPlan) {
  const planId = plan.id;
  const { connections } = allot.planApi;
  const { connectionId, accounts } = await parseResponse(
    connections.$post({ param: { planId }, json: { provider: "fake", publicToken: "fake-public-rbc" } }),
  );
  const { connectionAccountId } = accounts[0]!;
  const feed = { accountId: plan.accountId, activeFrom: addDays(today, -20) };
  await parseResponse(
    connections.accounts[":connectionAccountId"].feeds.$put({ param: { planId, connectionAccountId }, json: feed }),
  );
  await parseResponse(connections[":connectionId"].sync.$post({ param: { planId, connectionId } }));
  const { transactions } = await parseResponse(allot.planApi.approvals.$get({ param: { planId }, query: {} }));
  return transactions.filter((t) => t.payee === "Compass Card").at(-1)!;
}

test("a row left out for being like the bank's from another day can be imported anyway", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  const topUp = await topUpFromBank(allot, plan);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  await page.getByRole("button", { name: "Change account" }).click();
  await page.getByRole("menuitem", { name: "Import a bank file" }).click();
  const csv = `Date,Description,Amount\n${addDays(topUp.date, 2)},COMPASS ACCOUNT VANCOUVER,-50.00\n${today},LIBRARY FINE,-1.25\n`;
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "chequing.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Import 2 transactions" }).click();

  const leftOut = page.getByRole("region", { name: "Left out" });
  await expect(leftOut.getByRole("status")).toHaveText("Imported into Chequing: 1 to approve, 1 already there.");
  await expect(page.getByRole("button", { name: "Choose another file" })).toHaveCount(0);
  await expect(leftOut.getByRole("listitem")).toContainText("Already there: Compass Card on");
  await leftOut.getByRole("button", { name: /^Import COMPASS ACCOUNT VANCOUVER, .* anyway$/ }).click();
  await expect(leftOut.getByText("Imported", { exact: true })).toBeVisible();
  await leftOut.getByRole("button", { name: "Close" }).click();
  // Its name comes from the file's text, where the bank says Compass Card.
  await expect(
    page
      .getByRole("region", { name: "To approve" })
      .getByRole("listitem")
      .filter({ hasText: /Compass Account/ }),
  ).toHaveCount(1);
});

test("approve with the keyboard, one key at a time", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await importStatement(allot, plan);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const waiting = page.getByRole("region", { name: "To approve" });
  const rows = waiting.getByRole("listitem");
  const heading = (count: string) =>
    expect(waiting.getByRole("heading", { name: `${count} to approve` })).toBeVisible();
  await heading("3 transactions");

  // The keys are listed when asked for.
  await expect(waiting.locator("kbd")).toHaveCount(0);
  await waiting.getByRole("button", { name: "Shortcuts" }).click();
  await expect(waiting.locator("kbd", { hasText: "A" })).toBeVisible();

  // Without a row in focus, A does nothing. J goes to the first row, then down; K goes up, and stops at the first.
  await page.keyboard.press("a");
  await page.keyboard.press("j");
  await expect(rows.nth(0).getByRole("button", { name: /^Change / })).toBeFocused();
  await page.keyboard.press("j");
  await expect(rows.nth(1).getByRole("button", { name: /^Change / })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(2).getByRole("button", { name: /^Change / })).toBeFocused();
  await page.keyboard.press("k");
  await page.keyboard.press("k");
  await page.keyboard.press("k");
  await expect(rows.nth(0).getByRole("button", { name: /^Change / })).toBeFocused();
  await heading("3 transactions");

  // The browser's own shortcuts are left alone.
  const ready = waiting.getByRole("button", { name: /^Change Save On Foods/ }).first();
  await ready.focus();
  await page.keyboard.press("Control+a");
  await heading("3 transactions");

  // A approves the row, and the focus goes to another; Ctrl-Z brings it back.
  await page.keyboard.press("a");
  await heading("2 transactions");
  await expect(waiting.locator("[data-approve]:focus-within")).toHaveCount(1);
  await expect(page.getByRole("status").filter({ hasText: "Approved" })).toBeVisible();
  // Typing isn't a shortcut.
  const search = page.getByRole("searchbox", { name: "Search the transactions" });
  await search.press("z");
  await expect(search).toHaveValue("z");
  await search.fill("");
  await heading("2 transactions");
  await search.blur();
  await page.keyboard.press("Control+z");
  await heading("3 transactions");

  // One that needs a category goes to choosing it; Escape goes back to the row, and Enter saves and approves.
  const starbucks = waiting.getByRole("button", { name: /^Change Starbucks/ });
  await starbucks.focus();
  await page.keyboard.press("a");
  const category = waiting.getByRole("combobox", { name: "Category" });
  await expect(category).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(starbucks).toBeFocused();
  await page.keyboard.press("c");
  await category.fill("dining");
  await page.getByRole("option", { name: /Dining out/ }).click();
  await page.keyboard.press("Enter");
  await heading("2 transactions");
  await expect(waiting.locator("[data-approve]:focus-within")).toHaveCount(1);
  await page.keyboard.press("a");
  await heading("1 transaction");
  await page.keyboard.press("a");
  await expect(waiting).toBeHidden();

  // T makes the two sides of a suggested transfer one, with nothing left to approve in either account.
  const param = { planId: plan.id };
  const savings = await parseResponse(
    allot.planApi.accounts.$post({
      param,
      json: { name: "Savings", kind: "savings", startingBalance: 0, date: today },
    }),
  );
  const [account] = parseOfx(statement, "CAD");
  for (const [accountId, amount] of [
    [plan.accountId, -61_00],
    [savings.value.id, 61_00],
  ] as const) {
    const moved = { ...account!.file.transactions[0]!, providerTxnId: `moved ${amount}`, amount };
    await parseResponse(allot.planApi.import.file.$post({ param, json: { accountId, transactions: [moved] } }));
  }
  await page.goto(`/plans/${plan.id}/accounts/${savings.value.id}`);
  await expect(page.getByText(/^Looks like a transfer from Chequing/)).toBeVisible();
  await page.keyboard.press("j");
  await page.keyboard.press("t");
  await expect(waiting).toBeHidden();
  await expect(page.getByText(/Chequing/).first()).toBeVisible();
});

test("the keyboard goes on from what waits to be approved into the register, and back", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  // Enough that the last ones aren't rendered at first.
  for (let n = 1; n <= 60; n++) await allot.spend(plan, `Shop ${n}`, n, plan.groceries);
  await importStatement(allot, plan);
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const waiting = page.getByRole("region", { name: "To approve" });
  const lastWaiting = waiting
    .locator("[data-approve]")
    .nth(2)
    .getByRole("button", { name: /^Change / });
  const register = page.getByRole("region", { name: "Transactions" });
  const row = (index: number) => register.locator(`[data-index="${index}"]`).getByRole("button", { name: /^Change / });
  await expect(row(0)).toBeVisible();

  for (let n = 0; n < 3; n++) await page.keyboard.press("j");
  await expect(lastWaiting).toBeFocused();
  await page.keyboard.press("j");
  await expect(row(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(row(1)).toBeFocused();
  await page.keyboard.press("k");
  await page.keyboard.press("ArrowUp");
  await expect(lastWaiting).toBeFocused();

  // A long way down, each row comes into view; from one that's been scrolled away, too.
  for (let n = 0; n <= 45; n++) await page.keyboard.press("j");
  await expect(row(45)).toBeFocused();
  await expect(row(45)).toBeInViewport();
  await page.evaluate("window.scrollTo(0, 0)");
  await expect(row(45)).not.toBeInViewport();
  await page.keyboard.press("k");
  await expect(row(44)).toBeFocused();
  await expect(row(44)).toBeInViewport();

  // Going up, a row isn't left under the columns' names.
  for (let n = 0; n < 30; n++) await page.keyboard.press("k");
  await expect(row(14)).toBeFocused();
  await row(14).click({ trial: true });

  // Enter changes the row, and Escape comes back to it.
  await page.keyboard.press("Enter");
  await expect(register.getByRole("combobox", { name: "Payee" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row(14)).toBeFocused();

  // All the way back up, what waits isn't left under the account's balances either.
  for (let n = 0; n < 16; n++) await page.keyboard.press("k");
  const secondWaiting = waiting
    .locator("[data-approve]")
    .nth(1)
    .getByRole("button", { name: /^Change / });
  await expect(secondWaiting).toBeFocused();
  await secondWaiting.click({ trial: true });

  // A search has only the register.
  await page.getByRole("searchbox", { name: "Search the transactions" }).fill("Shop 6");
  await page.getByRole("searchbox", { name: "Search the transactions" }).press("Enter");
  await expect(page.getByText(/transactions? match/)).toBeVisible();
  await expect(waiting).toBeHidden();
  await page.getByRole("searchbox", { name: "Search the transactions" }).blur();
  await page.keyboard.press("j");
  await expect(row(0)).toBeFocused();
});
