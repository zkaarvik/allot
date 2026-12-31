/** Choosing where a newly linked bank's transactions go, when a request fails and it's tried again. */
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { LinkedBankAccount } from "../lib/connections";
import type { AccountSummary } from "../lib/plan";
import { account, showScreen, written } from "../test/screen";
import { ChooseFeeds } from "./LinkBankDialog";

const bankAccount = (connectionAccountId: string, name: string, subtype: string): LinkedBankAccount => ({
  connectionAccountId,
  providerAccountId: connectionAccountId,
  name,
  mask: null,
  type: "depository",
  subtype,
  balanceCurrent: 500_00,
  otherCurrency: null,
});

let banks = 0;

const failed = () => Response.json({ error: { code: "internal", message: "Allot didn't answer." } }, { status: 500 });

/**
 * Shows the choices for a bank with "Daily" and "Rainy day", with the plan's accounts kept as the server would.
 * `fails` says which requests to fail, such as "add Daily". One that fails "after" is saved, but its answer is lost.
 */
async function setUp({
  accounts = [],
  fails = {},
}: {
  accounts?: AccountSummary[];
  fails?: Record<string, "before" | "after">;
}) {
  // What was tried is kept by bank account, so each test has its own.
  const test = ++banks;
  const plan = [...accounts];
  const feeds: Record<string, { accountId: string; activeFrom: string }> = {};
  const byKey = new Map<string, unknown>();
  /** Does `save` unless it's to fail, and fails each step once. */
  const step = (name: string, save: () => unknown) => {
    const how = fails[name];
    delete fails[name];
    if (how === "before") return failed();
    const answer = save();
    return how === "after" ? failed() : answer;
  };
  const asked = await showScreen(
    () => (
      <ChooseFeeds
        planId="p1"
        linked={{
          connectionId: "c1",
          institutionName: "Maple Bank",
          accounts: [bankAccount(`b1-${test}`, "Daily", "chequing"), bankAccount(`b2-${test}`, "Rainy day", "savings")],
        }}
        bankToday="2026-12-14"
        onClose={() => {}}
      />
    ),
    {
      at: "/accounts",
      answers: {
        "GET /api/plans/p1/accounts": () => ({ accounts: plan }),
        "POST /api/plans/p1/accounts": ({ body, key }) => {
          const { name } = body as { name: string };
          return step(`add ${name}`, () => {
            if (!byKey.has(key!)) {
              const value = account(`new-${plan.length}`, name);
              plan.push(value);
              byKey.set(key!, { ...written(`Added ${name}`, ["accounts"], "account.create"), value });
            }
            return byKey.get(key!);
          });
        },
        "PUT /api/plans/p1/connections/accounts/:bank/feeds": ({ params, body }) => {
          const bank = params["bank"]!.split("-")[0]!;
          return step(`feed ${bank}`, () => {
            const feed = body as { accountId: string; activeFrom: string };
            feeds[bank] = feed;
            // An account from YNAB that has a bank has no date to take over from.
            const fed = plan.findIndex((a) => a.id === feed.accountId);
            plan[fed] = { ...plan[fed]!, bankFrom: null };
            return { accountSourceId: "s1", activeFrom: feed.activeFrom };
          });
        },
        "POST /api/plans/p1/connections/c1/sync": () => step("sync", () => ({ background: true, status: "ok" })),
      },
    },
  );
  return { ...asked, plan, feeds, names: () => plan.map((a) => a.name) };
}

const link = () => userEvent.click(page.getByRole("button", { name: "Link 2 accounts" }));
/** The menu of where a bank account's transactions go, with what's chosen in it. */
const choice = (bank: string, chosen: string) =>
  page.getByRole("button", { name: `${chosen} Where ${bank} transactions go`, exact: true });
const problem = page.getByText("Allot didn't answer.");

for (const [name, how] of [
  ["add Rainy day", "before"],
  ["add Daily", "after"],
  ["feed b1", "before"],
  ["feed b2", "after"],
  ["sync", "before"],
] as const) {
  test(`trying again adds each account once when "${name}" failed ${how} it was saved`, async () => {
    const { asked, names, feeds } = await setUp({ fails: { [name]: how } });
    await link();
    await expect.element(problem).toBeVisible();
    await link();
    await expect.element(problem).not.toBeInTheDocument();
    await expect.poll(() => asked.filter((a) => a.endsWith("/sync")).length).toBe(name === "sync" ? 2 : 1);

    expect(names()).toEqual(["Daily", "Rainy day"]);
    // The starting balance is the bank's on Dec 14, so transactions still come from the day after.
    expect(feeds).toEqual({
      b1: { accountId: "new-0", activeFrom: "2026-12-15" },
      b2: { accountId: "new-1", activeFrom: "2026-12-15" },
    });
  });
}

test("each menu's name says which bank account it's for", async () => {
  await setUp({});
  await expect.element(choice("Daily", "A new account, Daily")).toBeVisible();
  await expect.element(choice("Rainy day", "A new account, Rainy day")).toBeVisible();
});

test("after a failure, an account that was added is shown as the choice", async () => {
  await setUp({ fails: { "add Rainy day": "before" } });
  await link();
  await expect.element(problem).toBeVisible();
  await expect.element(choice("Daily", "Daily")).toBeVisible();
  await expect.element(choice("Rainy day", "A new account, Rainy day")).toBeVisible();
});

test("trying again keeps feeding an account from YNAB, instead of adding a new one", async () => {
  const fromYnab = { ...account("y1", "Everyday"), bankFrom: "2026-12-01" };
  const { asked, names, feeds } = await setUp({ accounts: [fromYnab], fails: { "add Rainy day": "before" } });
  await expect.element(choice("Daily", "Everyday")).toBeVisible();
  await link();
  await expect.element(problem).toBeVisible();
  // The accounts are read again after a failure, and Everyday has its bank by then.
  await expect.poll(() => asked.filter((a) => a === "GET /api/plans/p1/accounts").length).toBe(2);
  await link();
  await expect.poll(() => asked.filter((a) => a.endsWith("/sync")).length).toBe(1);

  expect(names()).toEqual(["Everyday", "Rainy day"]);
  expect(feeds["b1"]!.accountId).toBe("y1");
});
