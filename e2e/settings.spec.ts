import { expect, test } from "./fixtures";

test("each setting is a row that opens in place, and asks before leaving changes behind", async ({ page, allot }) => {
  const plan = await allot.newPlan("Robin");
  await page.goto(`/plans/${plan.id}/settings`);
  const nav = page.getByRole("navigation", { name: "Settings" });
  await expect(nav.getByRole("link", { name: /^Name and currency/ })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1, name: "Name and currency" })).toBeVisible();

  await page.getByRole("button", { name: `Plan name, ${plan.name}` }).click();
  const name = page.getByRole("textbox", { name: "Plan name" });
  await expect(name).toBeFocused();
  await name.fill(`${plan.name} B`);
  await nav.getByRole("link", { name: /^Household/ }).click();
  const ask = page.getByRole("dialog", { name: "Leave without saving?" });
  await ask.getByRole("button", { name: "Keep editing" }).click();
  await expect(name).toHaveValue(`${plan.name} B`);

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: `Plan name, ${plan.name} B` })).toBeFocused();
  await expect(nav.getByRole("heading", { name: `${plan.name} B` })).toBeVisible();
  await nav.getByRole("link", { name: /^Household/ }).click();
  await expect(ask).toBeHidden();
  await expect(page).toHaveURL(/\/settings\/household$/);
  await expect(page).toHaveTitle("Settings: Household · Allot");

  // Escape closes a row without saving.
  await page.getByRole("button", { name: /^Time zone/ }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Time zone/ })).toBeFocused();

  await page.goto(`/plans/${plan.id}/settings/nothing-here`);
  await expect(page).toHaveURL(/\/settings$/);

  // What used to be pages of their own still open.
  await page.goto(`/plans/${plan.id}/settings/region`);
  await expect(page).toHaveURL(/\/settings\/household#region$/);
  await expect(page.getByRole("heading", { name: "Country and time zone" })).toBeInViewport();
  await page.goto(`/plans/${plan.id}/settings/import-limit`);
  await expect(page.getByRole("checkbox", { name: /^Pause at the free plan's daily limit/ })).toBeVisible();
});

test("choose which categories belong in a shared one, and where settling up goes", async ({ page, allot }) => {
  const mine = await allot.newPlan("Robin");
  const theirs = await allot.newPlan("Jamie");
  await allot.api("POST", "/sharing/pairs", { planAId: mine.id, planBId: theirs.id });
  // Shared categories belong to the household, so this one's name is this test's own.
  const food = `Food ${mine.id.slice(-5)}`;
  await allot.api("POST", "/sharing/categories", { names: [food] });

  await page.goto(`/plans/${mine.id}/settings/shared-categories`);
  await expect(page).toHaveURL(/\/settings\/shared-expenses#shared-categories$/);
  const row = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: `Change ${food}` }) });
  await expect(row).toContainText("Choose one");

  await row.getByRole("button", { name: `Change ${food}` }).click();
  await page.getByRole("checkbox", { name: "Groceries" }).click({ force: true });
  // The only one in it is where settling up goes, without choosing.
  await expect(page.getByRole("button", { name: /^Groceries, the only one/ })).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(row.getByRole("button", { name: `Change ${food}` })).toBeFocused();
  await expect(row).not.toContainText("Choose one");

  await row.getByRole("button", { name: `Change ${food}` }).click();
  await page.getByRole("checkbox", { name: "Dining out" }).click({ force: true });
  await page.getByRole("button", { name: /Category for settlements/ }).click();
  await page.getByRole("option", { name: "Dining out (Everyday)" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(row.getByRole("button", { name: `Change ${food}` })).toContainText("Groceries, Dining out");

  const { mappings } = await allot.api("GET", "/sharing");
  const saved = mappings.filter((m: { planId: string }) => m.planId === mine.id).map((m: { kind: string; categoryId: string }) => `${m.kind} ${m.categoryId}`);
  expect(saved.sort()).toEqual([`import ${mine.groceries}`, `import ${mine.diningOut}`, `settlement ${mine.diningOut}`].sort());
});

test("removing Allot's data from the device empties the browser's storage, and no tab saves it again", async ({ page, context, allot }) => {
  const plan = await allot.newPlan("Robin");
  // As text, since it runs in the browser: these tests are typed for Node.
  const stored = () =>
    page.evaluate<string[]>(`new Promise((resolve, reject) => {
      const open = indexedDB.open("keyval-store");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const all = open.result.transaction("keyval").objectStore("keyval").getAllKeys();
        all.onsuccess = () => {
          open.result.close();
          resolve([...all.result.map(String), ...Object.keys(localStorage), ...Object.keys(sessionStorage)]);
        };
      };
    })`);
  await page.goto(`/plans/${plan.id}/settings/device`);
  const other = await context.newPage();
  await other.goto(`/plans/${plan.id}/accounts`);
  await page.evaluate(() => localStorage.setItem("allot-ynab-token", "made-up-token"));
  await expect.poll(stored).toEqual(expect.arrayContaining(["allot-saved-data", "allot-ynab-token"]));

  await page.getByRole("button", { name: "Remove data from this device" }).click();
  const ask = page.getByRole("dialog", { name: "Remove Allot's data from this device?" });
  await expect(ask).not.toContainText("YNAB import");
  await ask.getByRole("button", { name: "Remove data" }).click();
  const gone = "Allot's data is removed from this device";
  await expect(page.getByRole("heading", { name: gone })).toBeFocused();
  await expect(other.getByRole("heading", { name: gone })).toBeVisible();
  // Longer than the saving waits between two saves.
  await page.waitForTimeout(3000);
  expect(await stored()).toEqual([]);

  await page.getByRole("link", { name: "Open Allot again" }).click();
  await expect(page.getByRole("navigation").first()).toBeVisible();
});
