/** Adding a card or loan: which way round its starting balance is saved. */
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { showScreen, written } from "../test/screen";
import { AddAccountDialog } from "./AddAccountDialog";

const owed = page.getByRole("textbox", { name: "Amount owed", exact: true });
const owedToYou = page.getByRole("textbox", { name: "Amount owed to you", exact: true });
const toYou = page.getByRole("button", { name: "Change to owed to you" });
const byYou = page.getByRole("button", { name: "Change to owed by you" });

/** Opens the dialog with a card named, and gives the balances it saves. */
async function openForCard() {
  const saved: unknown[] = [];
  await showScreen(() => <AddAccountDialog planId="p1" isOpen onClose={() => {}} />, {
    at: "/accounts",
    answers: {
      "POST /api/plans/p1/accounts": ({ body }) => {
        saved.push((body as { startingBalance: number }).startingBalance);
        return { ...written("Added Visa.", ["accounts"], "account.create"), value: { id: "a2" } };
      },
    },
  });
  await userEvent.fill(page.getByRole("textbox", { name: "Account name" }), "Visa");
  await userEvent.click(page.getByRole("button", { name: /Type/ }));
  await userEvent.click(page.getByRole("option", { name: "Credit card" }));
  return saved;
}
const add = () => userEvent.click(page.getByRole("button", { name: "Add", exact: true }));

test("an amount typed with a minus is owed, and the form says so", async () => {
  const saved = await openForCard();
  await userEvent.fill(owed, "50");
  await expect.element(toYou).not.toBeInTheDocument();
  await userEvent.fill(owed, "−50");
  await expect.element(page.getByText("the account starts at $50.00 owed.", { exact: false })).toBeVisible();
  await add();
  await expect.poll(() => saved).toEqual([-50_00]);
});

test("an overpaid card is added with what the bank owes", async () => {
  const saved = await openForCard();
  await userEvent.fill(owed, "-50");
  await userEvent.click(toYou);
  await expect.element(owedToYou).toHaveValue("50.00");
  await expect.element(owedToYou).toHaveFocus();
  await add();
  await expect.poll(() => saved).toEqual([50_00]);
});

test("an amount changed to owed to you can be changed back", async () => {
  const saved = await openForCard();
  await userEvent.fill(owed, "-50");
  await userEvent.click(toYou);
  await userEvent.click(byYou);
  await expect.element(owed).toHaveFocus();
  await add();
  await expect.poll(() => saved).toEqual([-50_00]);
});
