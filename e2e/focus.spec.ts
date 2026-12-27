/** Where the keyboard's focus goes when what it was on goes away or turns off (technical design §14). */
import { parseResponse } from "hono/client";
import type { Locator, Page } from "playwright/test";
import { addDays } from "../src/domain/dates";
import { type Allot, expect, importStatement, newSharedCategory, pairedPlans, test, today } from "./fixtures";

/** Presses a button by keyboard. */
async function press(page: Page, button: Locator) {
  await button.focus();
  await page.keyboard.press("Enter");
}

async function choose(page: Page, menu: Locator, item: string) {
  await press(page, menu);
  await press(page, page.getByRole("menuitem", { name: item, exact: true }));
}

const target = (allot: Allot, planId: string, categoryId: string, monthlyTarget: number) =>
  parseResponse(
    allot.planApi.categories[":categoryId"].$patch({ param: { planId, categoryId }, json: { monthlyTarget } }),
  );

test("on the plan, the focus stays by a button that goes away", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await target(allot, plan.id, plan.groceries, 300_00);
  await page.goto(`/plans/${plan.id}`);
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
  const coin = page.getByRole("region", { name: "Waiting for a job" });

  // Every target reached: on to what else can be done about the money.
  await press(page, coin.getByRole("button", { name: /to reach 1 target/ }));
  await expect(coin.getByRole("button", { name: /to reach/ })).toHaveCount(0);
  await expect(coin.getByRole("button", { name: "Assign $700.00" })).toBeFocused();

  // More than there is: Take back stands in for Assign.
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").getByRole("textbox", { name: "Amount" }).fill("800");
  await press(page, page.getByRole("option", { name: /Dining out/ }));
  await expect(coin.getByRole("button", { name: "Take back $100.00" })).toBeFocused();

  // An amount that's chosen turns off.
  await press(page, button("Groceries"));
  const amounts = page.getByRole("region", { name: "Set Assigned to" });
  const chosen = amounts.getByRole("button", { disabled: false }).first();
  await chosen.focus();
  await page.keyboard.press("Enter");
  await expect(coin.getByRole("button", { name: "Take back $100.00" })).toHaveCount(0);
  await expect(amounts.locator("button:focus")).toHaveCount(1);
  await expect(amounts.locator("button:focus")).toBeEnabled();

  // Escape goes back to the button that opened the form.
  await press(page, button("Add a category to Everyday"));
  await expect(page.getByRole("textbox", { name: "Category name" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button("Add a category to Everyday")).toBeFocused();
  await press(page, button("Add a group"));
  await page.keyboard.press("Escape");
  await expect(button("Add a group")).toBeFocused();

  // Renamed, or not.
  await choose(page, button("Everyday"), "Rename");
  await expect(page.getByRole("textbox", { name: "Group name" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button("Everyday")).toBeFocused();
  await choose(page, button("Everyday"), "Rename");
  await expect(page.getByRole("textbox", { name: "Group name" })).toBeFocused();
  await page.keyboard.type("Most days");
  await page.keyboard.press("Enter");
  await expect(button("Most days")).toBeFocused();

  // A deleted category's place is taken by the one after it, or before the last.
  for (const name of ["Transit", "Gifts"]) {
    await press(page, button("Add a category to Most days"));
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
    await expect(button(name)).toBeVisible();
    await page.keyboard.press("Escape");
  }
  for (const [name, next] of [
    ["Transit", "Gifts"],
    ["Gifts", "Dining out"],
  ] as const) {
    await press(page, button(name));
    await choose(page, button(`Change ${name}`), "Delete");
    await press(page, page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }));
    await expect(button(name)).toHaveCount(0);
    await expect(button(next)).toBeFocused();
  }
});

test("in an account, the focus stays by a button that goes away", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await importStatement(allot, plan);
  for (const payee of ["Aritzia", "Best Buy", "Costco"]) await allot.spend(plan, payee, 10, plan.groceries);
  for (const [payee, days] of [
    ["Hollyburn", 5],
    ["Telus", 6],
  ] as const)
    await parseResponse(
      allot.planApi.scheduled.$post({
        param: { planId: plan.id },
        json: {
          accountId: plan.accountId,
          frequency: "monthly",
          date: addDays(today, days),
          payee,
          lines: [{ categoryId: plan.groceries, amount: -50_00 }],
        },
      }),
    );
  await page.goto(`/plans/${plan.id}/accounts/${plan.accountId}`);
  const row = page.getByRole("form", { name: "Add a transaction" });
  const add = page.getByRole("button", { name: "Add a transaction" });

  // A split's lines: on to the next one's button, or to a field when the last line can't go.
  await press(page, add);
  await press(page, row.getByRole("button", { name: "Split", exact: true }));
  await press(page, row.getByRole("button", { name: "Add a line" }));
  // Its category's list opens by itself, and closes as the focus leaves it.
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Tab");
  const lines = row.getByRole("button", { name: /^Remove line/ });
  await expect(lines).toHaveCount(3);
  await press(page, lines.first());
  await expect(lines).toHaveCount(2);
  await expect(lines.first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(lines).toHaveCount(1);
  await expect(row.getByRole("textbox", { name: "Amount for line 1" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row).toBeHidden();
  await expect(add).toBeFocused();

  // Deselect goes back to the ticked row.
  const register = page.getByRole("region", { name: "Transactions", exact: true });
  await register.getByRole("checkbox", { name: /^Select Best Buy/ }).focus();
  await page.keyboard.press("Space");
  await press(page, page.getByRole("button", { name: "Deselect" }));
  await expect(register.getByRole("button", { name: /^Change Best Buy/ })).toBeFocused();

  // Making a rule goes on to what's still to approve.
  const waiting = page.getByRole("region", { name: "To approve" });
  await press(page, waiting.getByRole("button", { name: /^Categorize Starbucks/ }));
  await waiting.getByRole("combobox", { name: "Category" }).fill("dining");
  await page.getByRole("option", { name: /Dining out/ }).click();
  await page.keyboard.press("Enter");
  await press(page, page.getByRole("button", { name: "Make rule" }));
  await expect(page.getByRole("button", { name: "Make rule" })).toHaveCount(0);
  await expect(waiting.getByRole("button", { name: /^Change / }).first()).toBeFocused();

  // Scheduled transactions, down to the last one.
  await press(page, page.getByRole("button", { name: /2 upcoming/ }));
  await choose(page, page.getByRole("button", { name: /^Options for Hollyburn/ }), "Delete");
  await expect(page.getByText("Hollyburn", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Options for Telus/ })).toBeFocused();
  await choose(page, page.getByRole("button", { name: /^Options for Telus/ }), "Delete");
  await expect(page.getByRole("region", { name: "Upcoming" })).toHaveCount(0);
  await expect(waiting.getByRole("button", { name: /^Change / }).first()).toBeFocused();
});

test("in payee rules and Settle up, the focus stays by a button that goes away", async ({ page, allot }) => {
  const { mine, theirs } = await pairedPlans(allot);
  const param = { planId: mine.id };
  await parseResponse(
    allot.planApi.rules.$post({
      param,
      json: { match: "contains", pattern: "zellers", payee: "Zellers", categoryId: mine.groceries },
    }),
  );
  await page.goto(`/plans/${mine.id}/rules`);
  const rules = page.getByRole("button", { name: /^Change the rule/ });
  await press(page, rules.first());
  await press(page, page.getByRole("button", { name: "Remove", exact: true }));
  await expect(rules).toHaveCount(1);
  await expect(rules.first()).toBeFocused();
  await page.keyboard.press("Enter");
  await press(page, page.getByRole("button", { name: "Remove", exact: true }));
  await expect(page.getByRole("heading", { name: "No rules yet" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add a rule" })).toBeFocused();

  const { id: shared } = await newSharedCategory(allot, mine, "Food");
  for (const plan of [mine, theirs])
    await parseResponse(
      allot.api.sharing.plans[":planId"].mappings.$put({
        param: { planId: plan.id },
        json: {
          import: [{ categoryId: plan.groceries, sharedCategoryId: shared }],
          settlement: [{ sharedCategoryId: shared, categoryId: plan.groceries }],
        },
      }),
    );
  for (const payee of ["Aritzia", "Best Buy"]) await allot.spend(mine, payee, 10, mine.groceries);
  await page.goto(`/plans/${mine.id}/accounts/${mine.accountId}`);
  for (const payee of ["Aritzia", "Best Buy"]) {
    const share = page.getByRole("button", { name: `Shared, ${payee}` });
    await share.click();
    await expect(share).toHaveText("Shared");
  }
  await page.goto(`/plans/${mine.id}/settle`);
  const toShare = page.getByRole("region", { name: "Not on a tab" });
  const adds = toShare.getByRole("button", { name: /^Add (Aritzia|Best Buy) to/ });
  await press(page, adds.first());
  await expect(adds).toHaveCount(1);
  await expect(toShare.locator(":focus")).toHaveCount(1);
  await press(page, adds.first());
  await expect(toShare).toHaveCount(0);
  await expect(page.locator("main :focus")).toHaveCount(1);
});
