/** Reports: the ranked list opens in place. */
import { parseResponse } from "hono/client";
import { addMonths } from "../src/domain/months";
import { expect, test, today } from "./fixtures";

test("a category in the spending report opens its transactions under it", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 75, plan.groceries);
  for (let i = 1; i <= 12; i++) await allot.spend(plan, `Cafe ${i}`, 2, plan.diningOut);
  await page.goto(`/plans/${plan.id}/reports`);

  const rows = page.getByRole("list", { name: "Spending by category" });
  await expect(rows.getByRole("button").first()).toHaveText(/Groceries.*\$75\.00.*75\.8%/);
  const dining = rows.getByRole("button", { name: /^Dining out/ });
  await dining.click();
  await expect(dining).toHaveAttribute("aria-expanded", "true");
  const lines = rows.getByRole("region", { name: "Spending in Dining out" });
  await expect(lines.getByRole("row")).toHaveCount(11);
  await lines.getByRole("button", { name: "Show all 12" }).click();
  await expect(lines.getByRole("row")).toHaveCount(13);
  await dining.click();
  await expect(lines).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Export CSV" })).toBeVisible();

  // The filters have no visible labels, but keep their names.
  const filters = page.getByRole("group", { name: "Filters" });
  await filters.getByRole("button", { name: "Categories All categories" }).click();
  await page.getByRole("dialog", { name: "Categories" }).getByText("Groceries").click();
  await page.keyboard.press("Escape");
  await expect(filters.getByRole("button", { name: "Categories Groceries" })).toBeVisible();
  await expect(rows.getByRole("button")).toHaveCount(1);
});

test("What changed says what's usual can't be known on a new plan", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await allot.spend(plan, "Costco", 75, plan.groceries);
  await page.goto(`/plans/${plan.id}/reports?report=changes&range=this-month`);
  await expect(page.getByRole("region", { name: "What changed" })).toContainText("needs 3 full months before this one");
});

test("What changed compares a month with the ones before it, and a row opens on its months", async ({
  page,
  allot,
}) => {
  const plan = await allot.newPlan("Robin");
  const month = today.slice(0, 7);
  // The first of each month, so it's among the same days whatever today is.
  const spendIn = (ago: number, dollars: number, categoryId: string) =>
    parseResponse(
      allot.planApi.transactions.$post({
        param: { planId: plan.id },
        json: {
          accountId: plan.accountId,
          date: `${addMonths(month, -ago)}-01`,
          payee: "Costco",
          lines: [{ categoryId, amount: -dollars * 100 }],
        },
      }),
    );
  for (let ago = 1; ago <= 6; ago++) {
    await spendIn(ago, 100, plan.groceries);
    await spendIn(ago, 60, plan.diningOut);
  }
  await spendIn(0, 180, plan.groceries);
  await spendIn(0, 20, plan.diningOut);
  await page.goto(`/plans/${plan.id}/reports?report=changes&range=this-month`);

  const report = page.getByRole("region", { name: "What changed" });
  await expect(report).toContainText("$40.00 more than usual");
  await expect(report).toContainText("Mostly Groceries.");
  const rows = report.getByRole("list", { name: "Changes by category" });
  await expect(rows.getByRole("button")).toHaveText([
    /Groceries.*\$180\.00, usually \$100\.00.*\+\$80\.00/,
    /Dining out.*\$20\.00, usually \$60\.00.*−\$40\.00/,
  ]);
  await rows.getByRole("button", { name: /^Groceries/ }).click();
  await expect(rows.getByRole("list", { name: "Groceries by month" }).getByRole("listitem")).toHaveCount(7);
  await expect(rows.getByText("1 purchase, as usual.")).toBeVisible();
  await expect(rows.getByRole("region", { name: "Spending in Groceries" }).getByRole("row")).toHaveCount(2);

  // Last month was at its usual.
  await page
    .getByRole("group", { name: "Filters" })
    .getByRole("button", { name: /Month$/ })
    .click();
  await page.getByRole("option", { name: "Last month" }).click();
  await expect(report).toContainText("The same as usual");

  // The plan began less than a year ago, so there's no last year to compare with.
  await page
    .getByRole("group", { name: "Filters" })
    .getByRole("button", { name: /Compared with$/ })
    .click();
  await page.getByRole("option", { name: "vs last year" }).click();
  await expect(report).toContainText("to compare with");
  await expect(page).toHaveURL(/usual=last-year/);
  await spendIn(13, 70, plan.groceries);
  await page.reload();
  await expect(report).toContainText("$90.00 more than last year");
  await expect(rows.getByRole("button", { name: /^Groceries/ })).toContainText("$100.00, was $70.00");
  // An open row lists last year's transactions too.
  await rows.getByRole("button", { name: /^Groceries/ }).click();
  await expect(rows.getByRole("region", { name: /^Spending in Groceries, / })).toHaveCount(2);
  await expect(rows.getByRole("region", { name: /^Spending in Groceries, / }).last()).toContainText("$70.00");
});
