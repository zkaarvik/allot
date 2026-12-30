/** The Bank links screen while a bank is linked, and changing where its transactions go, with the API played by the test. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { addDays } from "../../domain/dates";
import { PlanSettingsContext } from "../lib/planSettings";
import { account, today } from "../test/screen";
import "../styles.css";
import { ConnectionsScreen } from "./ConnectionsScreen";

afterEach(() => vi.unstubAllGlobals());

const bank = {
  connectionAccountId: "b1",
  name: "Everyday",
  mask: "1234",
  type: "depository",
  subtype: "chequing",
  balanceCurrent: 100_000,
  otherCurrency: null,
};

/** Shows the screen for a plan without links, where linking the made-up bank works. */
async function setUp({ providers = ["fake"], used = 0 } = {}) {
  let linked = false;
  const link = {
    id: "c1",
    provider: "fake",
    institutionName: "Maple Bank",
    status: "ok",
    lastSyncedAt: null,
    newAccountsAt: null,
    accounts: [{ ...bank, accountId: null }],
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input, location.href);
    switch (`${init?.method ?? "GET"} ${pathname}`) {
      case "GET /api/plans/p1/connections":
        return Response.json({ connections: linked ? [link] : [], plaidLinks: { used, limit: 10 } });
      case "GET /api/plans/p1/connections/providers":
        return Response.json({ providers });
      case "POST /api/plans/p1/connections/link-session":
        return Response.json({ today: "2026-12-14", institutions: [{ id: "maple", name: "Maple Bank" }] });
      case "POST /api/plans/p1/connections":
        linked = true;
        return Response.json({ connectionId: "c1", institutionName: "Maple Bank", accounts: [bank] }, { status: 201 });
      case "GET /api/plans/p1/accounts":
        return Response.json({ accounts: [] });
      default:
        throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${pathname}`);
    }
  });
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <PlanSettingsContext.Provider value={{ currency: "CAD", timeZone: "America/Vancouver" }}>
        <ConnectionsScreen planId="p1" />
      </PlanSettingsContext.Provider>
    </QueryClientProvider>,
  );
}

test("a bank that's linked shows at once, even when its accounts are left for later", async () => {
  await setUp();
  await expect.element(page.getByText("No bank links yet")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Link a bank" }));
  await userEvent.click(page.getByRole("button", { name: "Maple Bank" }));
  await userEvent.click(page.getByRole("button", { name: "Not now" }));

  await expect.element(page.getByRole("heading", { name: "Maple Bank" })).toBeVisible();
  await expect.element(page.getByText("1 account not used")).toBeVisible();
  await expect.element(page.getByText("No bank links yet")).not.toBeInTheDocument();
});

test("linking a bank through Plaid says first that it uses a link for good, and how many are used", async () => {
  await setUp({ providers: ["plaid"], used: 6 });
  await userEvent.click(page.getByRole("button", { name: "Link a bank" }));

  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("button", { name: "Sign in to a bank" })).toBeVisible();
  await expect
    .element(dialog.getByText("This uses 1 Plaid link, and removing the bank later doesn't free it. 6 of 10 used."))
    .toBeVisible();
});

/** Shows a linked bank account that feeds Chequing, and answers what's sent when that changes. */
async function setUpLinked() {
  const sent: unknown[] = [];
  const link = {
    id: "c1",
    provider: "fake",
    institutionName: "Maple Bank",
    status: "ok",
    lastSyncedAt: null,
    newAccountsAt: null,
    accounts: [{ ...bank, accountId: "a1" }],
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input, location.href);
    switch (`${init?.method ?? "GET"} ${pathname}`) {
      case "GET /api/plans/p1/connections":
        return Response.json({ connections: [link], plaidLinks: { used: 0, limit: 10 } });
      case "GET /api/plans/p1/connections/providers":
        return Response.json({ providers: ["fake"] });
      case "GET /api/plans/p1/accounts":
        return Response.json({
          accounts: [
            account("a1", "Chequing"),
            account("a2", "Joint"),
            { ...account("a3", "From YNAB"), bankFrom: "2026-10-06" },
          ],
        });
      case "PUT /api/plans/p1/connections/accounts/b1/feeds": {
        const body = JSON.parse(init?.body as string) as { activeFrom: string };
        sent.push(body);
        return Response.json({ accountSourceId: "s1", activeFrom: body.activeFrom });
      }
      default:
        throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${pathname}`);
    }
  });
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <PlanSettingsContext.Provider value={{ currency: "CAD", timeZone: "America/Vancouver" }}>
        <ConnectionsScreen planId="p1" />
      </PlanSettingsContext.Provider>
    </QueryClientProvider>,
  );
  const choose = async (name: string) => {
    await userEvent.click(page.getByRole("button", { name: /Where Everyday transactions go/ }));
    await userEvent.click(page.getByRole("option", { name }));
  };
  return { sent, choose };
}

test("changing the account a bank's transactions go to asks from which date, with today chosen", async () => {
  const { sent, choose } = await setUpLinked();
  await choose("Joint");
  const dialog = page.getByRole("dialog");
  const date = dialog.getByLabelText("Transactions from");
  await expect.element(date).toHaveValue(today);
  await expect.element(dialog.getByText("Transactions already in Chequing stay there.")).toBeVisible();

  // Nothing is sent when it's cancelled, or for a day that hasn't come.
  await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await expect.element(dialog).not.toBeInTheDocument();
  await choose("Joint");
  await userEvent.fill(date, addDays(today, 1));
  await userEvent.click(dialog.getByRole("button", { name: "Save" }));
  await expect.element(dialog).toBeVisible();
  expect(sent).toEqual([]);

  await userEvent.fill(date, addDays(today, -7));
  await userEvent.click(dialog.getByRole("button", { name: "Save" }));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(sent).toEqual([{ accountId: "a2", activeFrom: addDays(today, -7) }]);
});

test("an account from YNAB has no date to choose", async () => {
  const { choose } = await setUpLinked();
  await choose("From YNAB");
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText(/^From Oct 6.*, matched with what came from YNAB\.$/)).toBeVisible();
  await expect.element(dialog.getByLabelText("Transactions from")).not.toBeInTheDocument();
});
