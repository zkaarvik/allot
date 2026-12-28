import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { showScreen } from "../test/screen";
import { PhoneAccounts } from "./PhoneAccounts";

test("a search from a phone's list of accounts looks in all of them", async () => {
  await page.viewport(390, 800);
  const { address } = await showScreen(() => <PhoneAccounts planId="p1" />, { at: "/accounts", answers: {} });
  await userEvent.fill(page.getByRole("searchbox", { name: "Search the transactions" }), " costco ");
  await userEvent.keyboard("{Enter}");
  await expect.poll(address).toBe("/plans/p1/accounts?view=all&q=costco");
});
