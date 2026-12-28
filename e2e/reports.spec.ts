/** Reports: the ranked list opens in place. */
import { expect, test } from "./fixtures";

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
