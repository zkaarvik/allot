/** Choosing categories for a new plan, or naming your own: a name that's missing is asked for where it goes. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { providersQuery } from "../lib/connections";
import { accountsQuery, type MonthView } from "../lib/plan";
import { GettingStarted } from "./GettingStarted";

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: () => vi.fn(),
}));

async function start(groups: MonthView["groups"] = []) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(accountsQuery("plan").queryKey, { accounts: [] });
  client.setQueryData(providersQuery("plan").queryKey, { providers: [] });
  return render(
    <QueryClientProvider client={client}>
      <GettingStarted planId="plan" groups={groups} />
    </QueryClientProvider>,
  );
}

test("adding with a blank name goes to the blank field, and says what to do under it", async () => {
  const screen = await start();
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

test("your own groups and categories are typed with Enter, and stay typed when the dialog closes", async () => {
  const screen = await start();
  const open = screen.getByRole("button", { name: "Add your own" });
  await open.click();
  await expect.element(screen.getByRole("textbox", { name: "Name for group 1" })).toHaveFocus();
  await userEvent.keyboard("Bills{Enter}Rent{Enter}Phone{Enter}");
  await expect.element(screen.getByRole("textbox", { name: "Category 3 in Bills" })).toHaveFocus();
  await expect.element(screen.getByRole("button", { name: "Add 2 categories" })).toBeEnabled();

  await screen.getByRole("button", { name: "Add another group" }).click();
  await expect.element(screen.getByRole("textbox", { name: "Name for group 2" })).toHaveFocus();
  await userEvent.keyboard("Fun");
  await screen.getByRole("button", { name: "Add 2 categories" }).click();
  const first = screen.getByRole("textbox", { name: "Category 1 in Fun" });
  await expect.element(first).toHaveFocus();
  await expect.element(first).toHaveAccessibleDescription("Add a category to Fun, or remove the group.");

  await screen.getByRole("button", { name: "Remove Rent" }).click();
  await expect.element(screen.getByRole("textbox", { name: "Category 1 in Bills" })).toHaveValue("Phone");
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  await open.click();
  await expect.element(screen.getByRole("textbox", { name: "Category 1 in Bills" })).toHaveValue("Phone");
});

test("names and ticks changed in the list stay changed when the dialog closes", async () => {
  const screen = await start();
  const open = screen.getByRole("button", { name: "Choose categories" });
  await open.click();
  await screen.getByRole("textbox", { name: "Name for Rent" }).fill("Strata fees");
  await screen.getByRole("checkbox", { name: "Add Phone" }).click({ force: true });
  await expect.element(screen.getByRole("checkbox", { name: "Add Phone" })).not.toBeChecked();
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();

  await open.click();
  await expect.element(screen.getByRole("textbox", { name: "Name for Rent" })).toHaveValue("Strata fees");
  await expect.element(screen.getByRole("checkbox", { name: "Add Phone" })).not.toBeChecked();
});

test("a name cut at the limit says so under its field, in either list", async () => {
  const screen = await start();
  await screen.getByRole("button", { name: "Choose categories" }).click();
  const rent = screen.getByRole("textbox", { name: "Name for Rent" });
  await rent.fill("Rent ".repeat(30));
  await expect.element(rent).toHaveValue("Rent ".repeat(20));
  await expect.element(rent).toHaveAccessibleDescription("Maximum 100 characters");
  await userEvent.keyboard("{Escape}");

  await screen.getByRole("button", { name: "Add your own" }).click();
  const group = screen.getByRole("textbox", { name: "Name for group 1" });
  await group.fill("Bills ".repeat(20));
  await expect.element(group).toHaveAccessibleDescription("Maximum 100 characters");
  await group.fill("Bills");
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});

test("a group that's in the plan with nothing in it is there to fill", async () => {
  const screen = await start([{ id: "cottage", name: "Cottage", system: null, hidden: false, categories: [] }]);
  await screen.getByRole("button", { name: "Add your own" }).click();
  await expect.element(screen.getByRole("textbox", { name: "Name for group 1" })).toHaveValue("Cottage");
  await expect.element(screen.getByRole("textbox", { name: "Category 1 in Cottage" })).toHaveFocus();
});
