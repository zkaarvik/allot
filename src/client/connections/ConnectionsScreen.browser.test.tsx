/** The Bank links screen while a bank is linked, with the API played by the test. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { PlanSettingsContext } from "../lib/planSettings";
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
      case "GET /api/me":
        return Response.json({ plans: [] });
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
