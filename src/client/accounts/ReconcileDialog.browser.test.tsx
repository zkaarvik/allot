/** Reconciling a card: which way round the bank's balance is read. */
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { ReconcileView } from "../lib/reconcile";
import { account, showScreen } from "../test/screen";
import { ReconcileDialog } from "./ReconcileDialog";

const card = { ...account("a1", "Visa"), kind: "credit_card" as const };

async function open(view: Pick<ReconcileView, "clearedBalance" | "bank">) {
  await showScreen(() => <ReconcileDialog planId="p1" account={card} accounts={[card]} isOpen onClose={() => {}} />, {
    at: "/accounts/a1",
    answers: {
      "GET /api/plans/p1/accounts/a1/reconcile": () =>
        ({
          toReconcile: 1,
          toApprove: 0,
          lastReconciledAt: null,
          lastReconciledBalance: null,
          ...view,
        }) satisfies ReconcileView,
      "GET /api/plans/p1/transactions": () => ({ transactions: [], nextCursor: null, total: 0 }),
    },
  });
  await expect.element(page.getByRole("textbox", { name: /^Amount owed/ })).toBeVisible();
}
const owed = page.getByRole("textbox", { name: "Amount owed, from the bank" });
const owedToYou = page.getByRole("textbox", { name: "Amount owed to you, from the bank" });
const match = page.getByText("The balances match");
const adjustment = (amount: string) =>
  page.getByText(`An adjustment of ${amount} makes the balances match.`, { exact: false });

test("a balance typed with a minus is what's owed", async () => {
  await open({ clearedBalance: -120_00, bank: null });
  await expect.element(page.getByText("$120.00 owed", { exact: true })).toBeVisible();
  await userEvent.fill(owed, "−$120.00");
  await expect.element(match).toBeVisible();
});

test("an overpaid card's balance from the bank is owed to you", async () => {
  await open({ clearedBalance: 50_00, bank: { balance: 50_00, at: null, name: "Fake bank" } });
  await expect.element(owedToYou).toHaveValue("50.00");
  await expect.element(page.getByText("Fake bank gave $50.00 as owed to you.")).toBeVisible();
  await expect.element(match).toBeVisible();
});

test("an amount that doesn't match can change to owed to you, and back", async () => {
  await open({ clearedBalance: -120_00, bank: null });
  await userEvent.fill(owed, "50");
  await expect.element(adjustment("$70.00")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Change to owed to you" }));
  await expect.element(owedToYou).toHaveValue("50");
  await expect.element(owedToYou).toHaveFocus();
  await expect.element(adjustment("$170.00")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Change to owed by you" }));
  await expect.element(adjustment("$70.00")).toBeVisible();
});
