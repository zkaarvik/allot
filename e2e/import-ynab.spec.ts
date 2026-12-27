import { parseResponse } from "hono/client";
import type { Page } from "playwright/test";
import { ynabTestPlan } from "../src/domain/ynab/testPlan";
import { type Allot, expect, test, today } from "./fixtures";

const ynab = ynabTestPlan();

/** YNAB, played by the test: one token works, and it has two plans. */
async function playYnab(page: Page, plan = () => ynab) {
  await page.route("https://api.ynab.com/v1/**", (route) => {
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (route.request().headers()["authorization"] !== "Bearer made-up-token")
      return route.fulfill({ status: 401, headers, json: { error: { id: "401" } } });
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/plans") {
      return route.fulfill({
        headers,
        json: {
          data: {
            plans: [
              { id: "old", name: "Old plan", last_modified_on: "2020-01-05T00:00:00Z" },
              { id: "plan", name: ynab.name, last_modified_on: "2026-12-14T00:00:00Z" },
            ],
          },
        },
      });
    }
    return route.fulfill({ headers, json: { data: { plan: plan(), server_knowledge: 1 } } });
  });
}

/** Holds back YNAB's next whole plan, as it does while it puts a long history together, until told to send it. */
async function slowYnab(page: Page) {
  let send!: () => void;
  const told = new Promise<void>((resolve) => (send = resolve));
  await page.route(
    "https://api.ynab.com/v1/plans/*",
    async (route) => {
      await told;
      await route.fallback();
    },
    { times: 1 },
  );
  return send;
}

async function emptyPlan(allot: Allot) {
  const { plan } = await parseResponse(
    allot.api.plans.$post({
      json: { name: `From YNAB ${Math.random().toString(36).slice(2, 7)}`, personName: "Sam", currency: "CAD" },
    }),
  );
  return plan;
}

async function choosePlan(page: Page) {
  await page.getByLabel("YNAB access token").fill("made-up-token");
  await page.getByRole("button", { name: "Find my YNAB plans" }).click();
  await page.getByRole("button", { name: `Choose ${ynab.name}` }).click();
}

test("import a plan straight from YNAB, then check it and open the plan", async ({ page, allot }) => {
  const toAllot: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/plans")) toAllot.push(`${r.url()} ${JSON.stringify(r.headers())} ${r.postData() ?? ""}`);
  });
  await playYnab(page);
  const plan = await emptyPlan(allot);
  await page.goto(`/plans/${plan.id}/import`);

  await page.getByLabel("YNAB access token").fill("wrong");
  await page.getByRole("button", { name: "Find my YNAB plans" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "YNAB didn't accept that token. Copy it again, or create a new one.",
  );
  const send = await slowYnab(page);
  await choosePlan(page);

  // While YNAB takes its time, the page says so, and another screen can be used.
  await expect(page.getByRole("heading", { name: `Reading ${ynab.name}` })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Wait for YNAB" })).toHaveAttribute("aria-current", "step");
  await page.getByRole("link", { name: "Activity" }).click();
  await expect(page.getByText(`Reading ${ynab.name} from YNAB.`)).toBeVisible();
  send();
  await expect(page.getByText(`${ynab.name} is ready to look over.`)).toBeVisible();
  await page.getByRole("link", { name: "Look it over" }).click();

  // Only the account YNAB is vague about is asked about.
  const unsure = page.getByRole("region", { name: "What type is this account?" });
  await expect(unsure.getByRole("listitem")).toHaveCount(1);
  await unsure.getByRole("button", { name: /Type of Investments/ }).click();
  await page.getByRole("option", { name: /^Investment/ }).click();
  await expect(page.getByText("Takes a few minutes.")).toBeVisible();

  // When it can't start, what was chosen stays.
  let busy = true;
  await page.route(`**/api/plans/${plan.id}/import/ynab/start`, (route) =>
    busy
      ? route.fulfill({
          status: 409,
          json: { error: { code: "plan_busy", message: "The plan was changed at the same moment. Try again." } },
        })
      : route.continue(),
  );
  const start = page.getByRole("button", { name: /^Import \d+ transactions$/ });
  await start.click();
  await expect(page.getByRole("alert")).toHaveText("The plan was changed at the same moment. Try again.");
  await expect(page.getByRole("button", { name: /Type of Investments/ })).toContainText("Investment (RRSP");
  busy = false;
  await start.click();

  // The check runs by itself, and the plan is ready whatever it says.
  await expect(page.getByRole("heading", { level: 1, name: "Your plan is ready" })).toBeVisible();
  await expect(page.getByText(/figures? differs? from YNAB|figures differ from YNAB/)).toBeVisible();
  await page.getByRole("link", { name: "Open the plan" }).click();
  await expect(page.getByText("Groceries").first()).toBeVisible();

  const { accounts } = await parseResponse(allot.planApi.accounts.$get({ param: { planId: plan.id } }));
  expect(accounts.find((a) => a.name === "Investments")!.kind).toBe("investment");

  expect(toAllot.length).toBeGreaterThan(5);
  expect(toAllot.filter((r) => r.includes("made-up-token"))).toEqual([]);
});

test("an import that reaches the day's limit waits, on other screens and after a reload too, then carries on", async ({
  page,
  allot,
}) => {
  await playYnab(page);
  const plan = await emptyPlan(allot);
  let limited = true;
  await page.route(`**/api/plans/${plan.id}/import/ynab/transactions?*`, (route) =>
    limited
      ? route.fulfill({
          status: 409,
          json: {
            error: { code: "import_paused", message: "Used up.", details: { resumesAt: Date.now() + 3_600_000 } },
          },
        })
      : route.continue(),
  );
  const waits = page.getByRole("heading", { name: /^Import paused until \d/ });
  const unfinished = page.getByRole("heading", { name: "The import from YNAB isn't finished" });
  await page.goto(`/plans/${plan.id}/import`);
  await choosePlan(page);
  await page.getByRole("button", { name: /^Import \d+ transactions$/ }).click();
  await expect(waits).toBeVisible();

  // The status from before the import started is still remembered here: it mustn't cost the import its data.
  for (let i = 0; i < 2; i++) {
    await page.getByRole("link", { name: "Activity" }).click();
    await expect(unfinished).toBeVisible();
    await page.getByRole("button", { name: "Open the import" }).click();
    await expect(waits).toBeVisible();
  }

  // The next day, after a reload. YNAB isn't asked again: the browser kept what it was sending.
  await page.goto(`/plans/${plan.id}/accounts`);
  await expect(unfinished).toBeVisible();
  limited = false;
  await page.unroute("https://api.ynab.com/v1/**");
  await page.getByRole("button", { name: "Open the import" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your plan is ready" })).toBeVisible();
  await page.goto(`/plans/${plan.id}/accounts`);
  await expect(page.getByRole("region", { name: "Transactions" })).toBeVisible();
  await expect(unfinished).toHaveCount(0);
});

test("an import stopped at the day's limit says what's left to do, hides what had arrived, and lets another start", async ({
  page,
  allot,
}) => {
  await playYnab(page);
  const plan = await emptyPlan(allot);
  let limited = true;
  const pause = (path: string) =>
    page.route(`**/api/plans/${plan.id}/import/ynab/${path}`, (route) =>
      limited
        ? route.fulfill({
            status: 409,
            json: {
              error: { code: "import_paused", message: "Used up.", details: { resumesAt: Date.now() + 3_600_000 } },
            },
          })
        : route.continue(),
    );
  await pause("transactions?*");
  await page.goto(`/plans/${plan.id}/import`);
  await choosePlan(page);
  await page.getByRole("button", { name: /^Import \d+ transactions$/ }).click();
  await expect(page.getByRole("heading", { name: /^Import paused until \d/ })).toBeVisible();
  // Accounts have arrived, without their history.
  const { accounts } = await parseResponse(allot.planApi.accounts.$get({ param: { planId: plan.id } }));
  expect(accounts.length).toBeGreaterThan(0);
  await expect(page.getByRole("navigation", { name: "Accounts" })).toHaveCount(0);

  await pause("clear");
  await page.getByRole("button", { name: "Stop the import" }).click();
  await expect(page.getByRole("dialog")).toContainText("Deleting counts towards today's limit too");
  await page.getByRole("button", { name: "Stop and clear the plan" }).click();
  const stopped = page.getByRole("heading", { name: "The import is stopped" });
  await expect(stopped).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Accounts" })).toHaveCount(0);
  await page.getByRole("link", { name: "Activity" }).click();
  await expect(page.getByRole("heading", { name: "This plan is being emptied" })).toBeVisible();
  await page.getByRole("button", { name: "See how it's going" }).click();
  await expect(stopped).toBeVisible();

  // Another import can be chosen without waiting for that.
  await page.getByRole("button", { name: "Import a plan instead" }).click();
  await expect(page.getByRole("heading", { name: "Connect to YNAB" })).toBeVisible();

  // The next day, a browser that kept nothing finishes it.
  limited = false;
  await page.evaluate("void indexedDB.deleteDatabase('keyval-store')");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Connect to YNAB" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Accounts" })).toBeVisible();
  expect((await parseResponse(allot.planApi.accounts.$get({ param: { planId: plan.id } }))).accounts).toEqual([]);
});

test("a plan that follows YNAB is updated, keeps what was changed in Allot until told otherwise, and then goes on its own", async ({
  page,
  allot,
}) => {
  const changed = ynabTestPlan();
  await playYnab(page, () => changed);
  const plan = await emptyPlan(allot);
  await page.goto(`/plans/${plan.id}/import`);
  await choosePlan(page);
  await page.getByRole("button", { name: /^Import \d+ transactions$/ }).click();
  await page.getByRole("link", { name: "Open the plan" }).click();
  const note = page.getByText(/^Following YNAB, updated /);
  await expect(note).toBeVisible();

  // Something changed in Allot, then something new in YNAB with an account it's vague about.
  const { groups } = await parseResponse(
    allot.planApi.months[":month"].$get({ param: { planId: plan.id, month: "2026-11" } }),
  );
  const groceries = groups.flatMap((g) => g.categories).find((c) => c.name === "Groceries")!;
  await parseResponse(
    allot.planApi.months[":month"].assigned[":categoryId"].$put({
      param: { planId: plan.id, month: "2026-11", categoryId: groceries.id },
      json: { amount: 123_00 },
    }),
  );
  changed.accounts.push({ ...changed.accounts[2]!, id: "a-new", name: "Cabin", balance: 0, cleared_balance: 0 });
  changed.transactions.push({ ...changed.transactions[1]!, id: "t-new", amount: -45_000 });

  await page.getByRole("link", { name: "Update from YNAB" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Following YNAB" })).toBeVisible();
  // Nothing has been compared with YNAB as it is now, so the check says when it's from.
  const asOfLastUpdate = page.getByText(/^As of the last update, .+ YNAB\./);
  await expect(asOfLastUpdate).toBeVisible();
  // The token from the import still works. It's kept for next time only when that's chosen.
  await page.getByRole("button", { name: "Change the token" }).click();
  await page.getByLabel("YNAB access token").fill("made-up-token");
  await page.getByText("Remember the token on this device").click();
  await page.getByRole("button", { name: "Update from YNAB" }).click();
  await expect(page.getByRole("heading", { name: "What type is this new account?" })).toBeVisible();
  await page.getByRole("button", { name: "Finish the update" }).click();
  await expect(page.getByText("Updated. Transactions: 1 added. Also 1 other change to the plan.")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Account. Added." })).toContainText("Cabin");
  await expect(page.getByText("Next, look over 1 item changed in Allot")).toBeVisible();
  await expect(asOfLastUpdate).toHaveCount(0);

  const kept = page.getByRole("region", { name: "Changed in Allot" });
  await expect(kept.getByRole("listitem")).toHaveCount(1);
  await expect(kept.getByText("$123.00")).toBeVisible();
  await kept.getByRole("button", { name: "Use YNAB's version of Groceries" }).click();
  await expect(page.getByText("Updated: 1 other change to the plan.")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Groceries" })).toContainText("Before $123.00");
  await expect(page.getByText("Next, look over the figures that differ.")).toBeVisible();
  await expect(kept).toHaveCount(0);

  // The token is remembered, so the next update is one press.
  await page.reload();
  await page.getByRole("button", { name: "Update from YNAB" }).click();
  await expect(page.getByText("Up to date: nothing new in YNAB.")).toBeVisible();

  // An update carries on when the page is left, and can be cancelled.
  const update = page.getByRole("button", { name: "Update from YNAB" });
  const send = await slowYnab(page);
  await update.click();
  await page.getByRole("link", { name: "Activity" }).click();
  await expect(page.getByText("Updating from YNAB.")).toBeVisible();
  send();
  await expect(page.getByText("Up to date: nothing new in YNAB.")).toBeVisible();
  await page.goto(`/plans/${plan.id}/import`);
  await slowYnab(page);
  await update.click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(update).toBeEnabled();
  await page.getByRole("button", { name: "Change the token" }).click();
  await page.getByText("Remember the token on this device").click();
  await page.reload();
  await expect(page.getByLabel("YNAB access token")).toHaveValue("");

  // Leaving YNAB brings in what's new one last time, so it needs the token.
  changed.transactions.push({
    ...changed.transactions.find((t) => t.id === "t-shop")!,
    id: "t-last",
    date: today,
    amount: -45_670,
  });
  const leave = page.getByRole("region", { name: "Stop following YNAB" });
  await leave.getByRole("button", { name: "Stop following YNAB…" }).click();
  await expect(leave.getByText("Enter your access token above and update")).toBeVisible();
  await leave.getByRole("button", { name: "Keep following" }).click();
  await page.getByLabel("YNAB access token").fill("made-up-token");
  await leave.getByRole("button", { name: "Stop following YNAB…" }).click();
  await expect(leave.getByText(/^Up to date\./)).toBeVisible();
  await leave.getByRole("button", { name: "Stop following YNAB", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No longer following YNAB" })).toBeVisible();
  const { transactions } = await parseResponse(
    allot.planApi.transactions.$get({ param: { planId: plan.id }, query: {} }),
  );
  expect(transactions.map((t) => t.amount)).toContain(-4567);

  // Importing again would lose what was done in Allot, so it waits until that's agreed to.
  await page.getByText("Import again", { exact: true }).click();
  await page.getByRole("button", { name: "Choose what to import" }).click();
  await page.getByRole("button", { name: "Find my YNAB plans" }).click();
  await page.getByRole("button", { name: `Choose ${ynab.name}` }).click();
  await expect(page.getByText(/^Importing again removes every change made in /)).toBeVisible();
  const again = page.getByRole("button", { name: /^Import \d+ transactions$/ });
  await expect(again).toBeDisabled();
  await page.getByText(`Replace everything in ${plan.name}`).click();
  await again.click();
  await expect(page.getByRole("heading", { level: 1, name: "Your plan is ready" })).toBeVisible();
});
