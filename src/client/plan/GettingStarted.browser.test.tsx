/** Choosing categories for a new plan: a ticked one left without a name says so where the name goes. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { providersQuery } from "../lib/connections";
import { accountsQuery } from "../lib/plan";
import { GettingStarted } from "./GettingStarted";

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: () => vi.fn(),
}));

test("adding with a blank name goes to the blank field, and says what to do under it", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(accountsQuery("plan").queryKey, { accounts: [] });
  client.setQueryData(providersQuery("plan").queryKey, { providers: [] });
  const screen = await render(
    <QueryClientProvider client={client}>
      <GettingStarted planId="plan" hasCategories={false} addGroup={null} />
    </QueryClientProvider>,
  );
  await screen.getByRole("button", { name: "Choose categories" }).click();
  const rent = screen.getByRole("textbox", { name: "Name for Rent" });
  await rent.fill("");
  await screen.getByRole("button", { name: /^Add \d+ categories$/ }).click();

  await expect.element(rent).toHaveFocus();
  await expect.element(rent).toHaveAccessibleDescription("Give every ticked category a name, or untick it.");

  // A second try goes back to it.
  await screen.getByRole("button", { name: /^Add \d+ categories$/ }).click();
  await expect.element(rent).toHaveFocus();

  await rent.fill("Strata fees");
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(rent).toHaveFocus();
});
