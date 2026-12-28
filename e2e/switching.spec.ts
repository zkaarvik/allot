import { expect, test } from "./fixtures";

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
