import { parseResponse } from "hono/client";
import { type Allot, expect, newSharedCategory, pairedPlans, test } from "./fixtures";

const tabName = "Everyday expenses";

/** Two plans that share, with Groceries in both going to one shared category. Dining out goes to none. */
async function sharingPlans(allot: Allot) {
  const { mine, theirs } = await pairedPlans(allot);
  const { id: shared, name } = await newSharedCategory(allot, mine, "Food");
  for (const plan of [mine, theirs]) {
    const param = { planId: plan.id };
    const json = {
      import: [{ categoryId: plan.groceries, sharedCategoryId: shared }],
      settlement: [{ sharedCategoryId: shared, categoryId: plan.groceries }],
    };
    await parseResponse(allot.api.sharing.plans[":planId"].mappings.$put({ param, json }));
    await parseResponse(
      allot.api.sharing.plans[":planId"]["settlement-account"].$put({ param, json: { accountId: plan.accountId } }),
    );
  }
  return { mine, theirs, name };
}

test("the keyboard changes a register row's category and shares it", async ({ page, allot }) => {
  const { mine } = await sharingPlans(allot);
  await allot.spend(mine, "Costco", 100, mine.groceries);
  await page.goto(`/plans/${mine.id}/accounts/${mine.accountId}`);
  const row = page.getByRole("button", { name: /^Change Costco/ });
  const shared = page.getByRole("button", { name: "Shared, Costco" });
  await expect(shared).toBeAttached();

  await page.keyboard.press("j");
  await expect(row).toBeFocused();
  await page.keyboard.press("s");
  await expect(shared).toHaveText("Shared");
  await expect(row).toBeFocused();
  await page.keyboard.press("s");
  await expect(shared).toHaveText("Share");

  await page.keyboard.press("c");
  const category = page.getByRole("combobox", { name: "Category" });
  await expect(category).toBeFocused();
  await category.fill("dining");
  await page.getByRole("option", { name: /Dining out/ }).click();
  await page.keyboard.press("Enter");
  await expect(row).toBeFocused();
  await expect(page.getByRole("region", { name: "Transactions" }).getByText("Dining out")).toBeVisible();
});

test("mark spending as shared, settle the tab, and see both plans agree", async ({ page, allot }) => {
  const { mine, theirs } = await sharingPlans(allot);
  await allot.spend(mine, "Costco", 100, mine.groceries);

  await page.goto(`/plans/${mine.id}/accounts/${mine.accountId}`);
  await page.getByRole("button", { name: "Shared, Costco" }).click();
  await expect(page.getByRole("button", { name: "Shared, Costco" })).toHaveText("Shared");

  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: /^Settle up/ })
    .click();
  const waiting = page.getByRole("region", { name: "Not on a tab" });
  await expect(waiting.getByText("Once it's added, Jamie owes you $50.00.")).toBeVisible();
  await waiting.getByRole("button", { name: `Add 1 to ${tabName}` }).click();
  await expect(page.getByRole("heading", { name: "Jamie owes you $50.00" })).toBeVisible();
  const onTab = page.getByRole("region", { name: `On ${tabName}` });
  await expect(onTab.getByText("+$50.00")).toBeVisible();
  await onTab.getByRole("button", { name: "By category" }).click();
  await expect(onTab.getByRole("table").getByRole("cell", { name: "$100.00" })).toBeVisible();
  await expect(onTab.getByRole("table").getByRole("cell", { name: "+$50.00" })).toBeVisible();
  // It takes the place of the items.
  await expect(onTab.getByText("Costco")).toHaveCount(0);
  await onTab.getByRole("button", { name: "Items" }).click();
  await expect(onTab.getByText("Costco")).toBeVisible();

  // The other plan says what it owes, even in a category that's hidden.
  await page.goto(`/plans/${theirs.id}`);
  const owes = page.getByRole("link", { name: "$50.00 you owe for Groceries. Open Settle up" });
  await expect(owes).toBeVisible();
  await parseResponse(
    allot.planApi.categories[":categoryId"].$patch({
      param: { planId: theirs.id, categoryId: theirs.groceries },
      json: { hidden: true },
    }),
  );
  await page.reload();
  await expect(owes).toBeVisible();
  await parseResponse(
    allot.planApi.categories[":categoryId"].$patch({
      param: { planId: theirs.id, categoryId: theirs.groceries },
      json: { hidden: false },
    }),
  );

  // The plan says what's coming back to the category, and the marker opens Settle up.
  await page.goto(`/plans/${mine.id}`);
  await page.getByRole("link", { name: "$50.00 owed to you for Groceries. Open Settle up" }).click();

  await page.getByRole("button", { name: "Settle up", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settle up" });
  await expect(dialog.getByRole("region", { name: "In Robin's plan" }).getByText("+$50.00").first()).toBeVisible();
  await expect(dialog.getByRole("region", { name: "In Jamie's plan" }).getByText("−$50.00").first()).toBeVisible();
  await dialog.getByRole("button", { name: "Settle $50.00" }).click();
  await expect(dialog).toBeHidden();
  // The receipt opens, to send to Jamie.
  await expect(page.getByRole("heading", { name: "Jamie owed you $50.00" })).toBeVisible();
  await expect(page.getByRole("img", { name: /Spending on .* Jamie pays Robin \$50\.00/ })).toBeVisible();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy image" }).click();
  await expect(page.getByText("Copied the image.")).toBeVisible();
  const copied = await page.evaluate(
    "navigator.clipboard.read().then(([item]) => item.getType('image/png')).then(createImageBitmap).then((image) => image.width)",
  );
  expect(copied).toBe(1200);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save image" }).click();
  expect((await download).suggestedFilename()).toMatch(/^allot-.+\.png$/);
  // It can be opened again from Settle up.
  await page.getByRole("main").getByRole("link", { name: "Settle up" }).click();
  await page
    .getByRole("region", { name: "Recently settled" })
    .getByRole("link", { name: `${tabName} Jamie owed you $50.00` })
    .click();
  const past = page.getByRole("region", { name: "What was settled" });
  await expect(past.getByRole("table").getByRole("cell", { name: "$100.00" })).toBeVisible();
  await expect(past.getByRole("region", { name: "In Jamie's plan" }).getByText("−$50.00").first()).toBeVisible();

  // Each side's share is $50.00, and each account shows what the e-Transfer will do.
  for (const [plan, balance] of [
    [mine, "$950.00"],
    [theirs, "$950.00"],
  ] as const) {
    await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
    await expect(page.getByText(balance, { exact: true }).first()).toBeVisible();
    await page.goto(`/plans/${plan.id}`);
    await expect(page.getByRole("button", { name: /^Groceries: −\$50\.00 available/ })).toBeVisible();
    await expect(page.getByText(/owed to you|you owe/)).toHaveCount(0);
  }

  // Undo asks first, from the activity list too, as it can't be undone. Then it takes it out of both.
  const asks = page.getByRole("dialog", { name: "Undo the settlement?" });
  await page.goto(`/plans/${mine.id}/activity`);
  await page.getByRole("button", { name: `Undo "Settled the ${tabName} tab` }).click();
  await asks.getByRole("button", { name: "Cancel" }).click();
  await expect(asks).toBeHidden();
  await page.goto(`/plans/${mine.id}/settle`);
  await page
    .getByRole("region", { name: "Recently settled" })
    .getByRole("button", { name: `Undo settling ${tabName}` })
    .click();
  await expect(asks.getByText(`${tabName}: Jamie owed you $50.00`)).toBeVisible();
  await asks.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText("Jamie owes you $50.00")).toBeVisible();
  await page.goto(`/plans/${theirs.id}/accounts/${theirs.accountId}`);
  await expect(page.getByText("$1,000.00", { exact: true }).first()).toBeVisible();
});

test("choose a category and split for an item, add it to a second tab, and take it off", async ({ page, allot }) => {
  const { mine, theirs, name } = await sharingPlans(allot);
  await allot.spend(mine, "Earls Kitchen", 80, mine.diningOut);
  await page.goto(`/plans/${mine.id}/accounts/${mine.accountId}`);
  await page.getByRole("button", { name: "Shared, Earls Kitchen" }).click();
  await expect(page.getByRole("button", { name: "Shared, Earls Kitchen" })).toHaveText("Shared");

  // Both see the category it has in Robin's plan.
  const source = page.getByRole("region", { name: "Not on a tab" }).getByText("from Dining out", { exact: true });
  await page.goto(`/plans/${theirs.id}/settle`);
  await expect(source).toBeVisible();
  await page.goto(`/plans/${mine.id}/settle`);
  await expect(source).toBeVisible();
  await expect(page.getByRole("heading", { name: "Nothing to settle with Jamie" })).toBeVisible();
  await page.getByRole("heading", { level: 1 }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Open a new tab" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Change tabs" }).click();
  await page.getByRole("menuitem", { name: "Open a new tab" }).click();
  await expect(page.getByRole("textbox", { name: "Tab name" })).toHaveValue(tabName);
  await page.getByRole("textbox", { name: "Tab name" }).fill("Japan trip");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  // The new tab opens, and its name goes in the address.
  const tabs = page.getByRole("navigation", { name: "Open tabs" });
  await expect(tabs.getByRole("link", { name: "Japan trip" })).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("region", { name: "On Japan trip" }).getByText("Nothing on Japan trip yet"),
  ).toBeVisible();

  // The item has no shared category, so its button opens it; Jamie owes all of it.
  await page.getByRole("button", { name: "Needs a category: Earls Kitchen" }).click();
  const dialog = page.getByRole("dialog", { name: "Earls Kitchen" });
  await dialog.getByRole("button", { name: /Shared category/ }).click();
  await page.getByRole("option", { name }).click();
  // A custom share left empty is asked for, not saved as 0%.
  await dialog.getByRole("button", { name: /Split/ }).click();
  await page.getByRole("option", { name: "Custom share for Robin" }).click();
  await dialog.getByRole("textbox", { name: "Robin's share (%)" }).fill("");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByText("The share is a percentage from 0 to 100")).toBeVisible();
  await dialog.getByRole("button", { name: /Split/ }).click();
  await page.getByRole("option", { name: "Jamie owes all of it" }).click();
  await expect(dialog.getByText("Your share: $0.00")).toBeVisible();
  await dialog.getByRole("button", { name: "Save and add to Japan trip" }).click();
  await expect(page.getByRole("heading", { name: "Jamie owes you $80.00" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Not on a tab" })).toHaveCount(0);

  await tabs.getByRole("link", { name: tabName }).click();
  await expect(page.getByRole("heading", { name: "Nothing to settle with Jamie" })).toBeVisible();
  await tabs.getByRole("link", { name: "Japan trip" }).click();

  await page
    .getByRole("region", { name: "On Japan trip" })
    .getByRole("button", { name: /^Change Earls Kitchen/ })
    .click();
  await page.getByRole("button", { name: "Take off the tab" }).click();
  await expect(page.getByRole("region", { name: "Not on a tab" }).getByText("Earls Kitchen")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Nothing to settle with Jamie" })).toBeVisible();
});

test("what either plan is missing is chosen while settling up", async ({ page, allot }) => {
  const { mine } = await pairedPlans(allot);
  const { id: shared, name } = await newSharedCategory(allot, mine, "Meals");
  // Robin's plan needs only an account; Jamie's needs a category too.
  const param = { planId: mine.id };
  await parseResponse(
    allot.api.sharing.plans[":planId"].mappings.$put({
      param,
      json: { import: [{ categoryId: mine.diningOut, sharedCategoryId: shared }] },
    }),
  );
  const share = async (amount: number) => {
    await allot.spend(mine, "Earls Kitchen", amount / 100, mine.diningOut);
    const { transactions } = await parseResponse(allot.planApi.transactions.$get({ param, query: {} }));
    const line = transactions.flatMap((t) => t.lines).find((l) => l.amount === -amount)!;
    await parseResponse(allot.planApi.shared.$post({ param, json: { lineIds: [line.id] } }));
  };
  await share(80_00);
  await parseResponse(allot.planApi.settle["add-all"].$post({ param, json: {} }));

  await page.goto(`/plans/${mine.id}/settle`);
  await page.getByRole("button", { name: "Settle up", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settle up" });
  const settle = dialog.getByRole("button", { name: "Settle $40.00" });
  const choose = async (field: RegExp, option: string) => {
    await dialog.getByRole("button", { name: field }).click();
    await page.getByRole("option", { name: option }).click();
  };
  await expect(settle).toBeDisabled();
  await choose(/Settlement account in your plan/, "Chequing");
  await choose(/Settlement account in Jamie's plan/, "Chequing");
  await expect(settle).toBeDisabled();
  await choose(new RegExp(`Category for ${name} in Jamie's plan`), "Groceries (Everyday)");
  const inTheirs = dialog.getByRole("region", { name: "In Jamie's plan" });
  await expect(inTheirs.getByText("Groceries")).toBeVisible();
  // A wrong choice can be changed.
  await choose(new RegExp(`Category for ${name} in Jamie's plan`), "Dining out (Everyday)");
  await expect(inTheirs.getByText("Dining out")).toBeVisible();
  await expect(inTheirs.getByText("Groceries")).toHaveCount(0);
  await settle.click();
  await expect(page.getByRole("heading", { name: "Jamie owed you $40.00" })).toBeVisible();

  // With that tab settled, adding more opens a new one, which can be named.
  await share(20_00);
  await page.goto(`/plans/${mine.id}/settle`);
  await page.getByRole("button", { name: "Add 1 to a new tab" }).click();
  const naming = page.getByRole("dialog", { name: "Add to a new tab" });
  await expect(naming.getByRole("textbox", { name: "Tab name" })).toHaveValue(tabName);
  await naming.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("region", { name: `On ${tabName}` }).getByText("Earls Kitchen")).toBeVisible();
  await expect(naming).toBeHidden();
  await page.keyboard.press("ControlOrMeta+z");
  await page.getByRole("button", { name: "Add 1 to a new tab" }).click();
  await naming.getByRole("textbox", { name: "Tab name" }).fill("January");
  await naming.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("region", { name: "On January" }).getByText("Earls Kitchen")).toBeVisible();
});
