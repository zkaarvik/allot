/**
 * Choosing "A new account" for a bank account on the Bank links screen, when a request fails and it's tried again. The
 * first try can also have been in the dialog for linking a bank.
 */
import { useState } from "react";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { addDays } from "../../domain/dates";
import { ConnectionsScreen } from "../connections/ConnectionsScreen";
import type { Connection } from "../lib/connections";
import type { AccountSummary } from "../lib/plan";
import { account, showScreen, today, written } from "../test/screen";
import { Toaster } from "../ui/Toaster";
import { ChooseFeeds } from "./LinkBankDialog";

const failed = () => Response.json({ error: { code: "internal", message: "Allot didn't answer." } }, { status: 500 });

let banks = 0;

/**
 * Shows a bank link whose one account, "Daily", isn't used, with the plan's accounts kept as the server would. The
 * first request to "add" the account or to "feed" it fails. One that fails "after" is saved, but its answer is lost.
 * With `linkedOn`, the choices for a bank linked that day are shown first, until they're closed.
 */
async function setUp(step: "add" | "feed", how: "before" | "after", linkedOn?: string) {
  // What was tried is kept by bank account, so each test has its own.
  const bankId = `b${++banks}`;
  const plan: AccountSummary[] = [];
  const feeds: { accountId: string; activeFrom: string }[] = [];
  const byKey = new Map<string, unknown>();
  let failing = true;
  const answer = (name: "add" | "feed", save: () => unknown) => {
    const fails = failing && name === step;
    if (fails) failing = false;
    if (fails && how === "before") return failed();
    const saved = save();
    return fails ? failed() : saved;
  };
  const link = (): Connection => ({
    id: "c1",
    provider: "fake",
    institutionName: "Maple Bank",
    status: "ok",
    statusDetail: null,
    lastAttemptAt: null,
    lastSyncedAt: null,
    newAccountsAt: null,
    accounts: [
      {
        connectionAccountId: bankId,
        name: "Daily",
        mask: "1234",
        type: "depository",
        balanceCurrent: 500_00,
        balanceAvailable: null,
        balanceAt: null,
        otherCurrency: null,
        accountId: feeds.at(-1)?.accountId ?? null,
        activeFrom: feeds.at(-1)?.activeFrom ?? null,
      },
    ],
  });
  function Screen() {
    const [linking, setLinking] = useState(linkedOn !== undefined);
    if (!linking || !linkedOn)
      return (
        <>
          <ConnectionsScreen planId="p1" />
          <Toaster />
        </>
      );
    const accounts = link().accounts.map((a) => ({ ...a, providerAccountId: bankId, subtype: "chequing" }));
    return (
      <ChooseFeeds
        planId="p1"
        linked={{ connectionId: "c1", institutionName: "Maple Bank", accounts }}
        bankToday={linkedOn}
        onClose={() => setLinking(false)}
      />
    );
  }
  const { client } = await showScreen(Screen, {
    at: "/connections",
    answers: {
      "GET /api/plans/p1/connections": () => ({ connections: [link()], plaidLinks: { used: 0, limit: 10 } }),
      "GET /api/plans/p1/accounts": () => ({ accounts: [...plan] }),
      "POST /api/plans/p1/accounts": ({ body, key }) =>
        answer("add", () => {
          if (!byKey.has(key!)) {
            const value = account(`new-${byKey.size}`, (body as { name: string }).name);
            plan.push(value);
            byKey.set(key!, { ...written("Added an account", ["accounts"], "account.create"), value });
          }
          return byKey.get(key!);
        }),
      "PUT /api/plans/p1/connections/accounts/:bank/feeds": ({ body }) =>
        answer("feed", () => {
          const feed = body as { accountId: string; activeFrom: string };
          feeds.push(feed);
          return { accountSourceId: "s1", activeFrom: feed.activeFrom };
        }),
    },
  });
  if (!linkedOn) await userEvent.click(page.getByText("1 account not used"));
  return { client, plan, feeds, names: () => plan.map((a) => a.name) };
}

const menu = () => page.getByRole("button", { name: /Where Daily transactions go/ });
const choose = async (option: string) => {
  await userEvent.click(menu());
  await userEvent.click(page.getByRole("option", { name: option, exact: true }));
};
const problem = page.getByText("Allot didn't answer.");

for (const [step, how, again] of [
  ["add", "before", "A new account, Daily"],
  // Allot can't tell that the account there is the one it added until it asks again.
  ["add", "after", "A new account, Daily 1234"],
  ["feed", "before", "A new account, Daily"],
] as const) {
  test(`choosing a new account again adds one when "${step}" failed ${how} it was saved`, async () => {
    const { feeds, names } = await setUp(step, how);
    await choose("A new account, Daily");
    await expect.element(problem).toBeVisible();
    await choose(again);
    await expect
      .element(page.getByText("Transactions from Daily now go to a new account, starting tomorrow."))
      .toBeVisible();

    expect(names()).toEqual(["Daily"]);
    expect(feeds).toEqual([{ accountId: "new-0", activeFrom: addDays(today, 1) }]);
  });
}

test("choosing the added account by its name brings in transactions from the day after its starting balance", async () => {
  const { feeds } = await setUp("feed", "before");
  await choose("A new account, Daily");
  await expect.element(problem).toBeVisible();
  await choose("Daily");
  await expect.element(page.getByText("Transactions from Daily now go to Daily, starting tomorrow.")).toBeVisible();

  expect(feeds).toEqual([{ accountId: "new-0", activeFrom: addDays(today, 1) }]);
});

test("the account is remembered when the list is closed in between", async () => {
  const { names } = await setUp("feed", "before");
  await choose("A new account, Daily");
  await expect.element(problem).toBeVisible();
  await userEvent.click(page.getByText("1 account not used"));
  await expect.element(menu()).not.toBeInTheDocument();
  await userEvent.click(page.getByText("1 account not used"));
  await choose("A new account, Daily");
  await expect.element(page.getByText(/now go to a new account/)).toBeVisible();

  expect(names()).toEqual(["Daily"]);
});

test("another account is added when the first one has been removed since", async () => {
  const { client, plan, feeds, names } = await setUp("feed", "before");
  await choose("A new account, Daily");
  await expect.element(problem).toBeVisible();
  // As undoing it from the activity list does.
  plan.length = 0;
  await client.invalidateQueries();
  await choose("A new account, Daily");
  await expect.element(page.getByText(/now go to a new account/)).toBeVisible();

  expect(names()).toEqual(["Daily"]);
  expect(feeds.map((f) => f.accountId)).toEqual(["new-1"]);
});

for (const [step, how, again] of [
  ["add", "after", "A new account, Daily 1234"],
  ["feed", "before", "A new account, Daily"],
  ["feed", "before", "Daily"],
] as const) {
  test(`after linking a bank failed ${how} "${step}" was saved, choosing "${again}" uses the account it added`, async () => {
    const { feeds, names } = await setUp(step, how, addDays(today, -3));
    await userEvent.click(page.getByRole("button", { name: "Link 1 account" }));
    await expect.element(problem).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Not now" }));
    await userEvent.click(page.getByText("1 account not used"));
    await choose(again);
    await expect.element(page.getByText(/^Transactions from Daily now go to/)).toBeVisible();

    expect(names()).toEqual(["Daily"]);
    // The day after its starting balance, however long ago that was.
    expect(feeds).toEqual([{ accountId: "new-0", activeFrom: addDays(today, -2) }]);
  });
}
