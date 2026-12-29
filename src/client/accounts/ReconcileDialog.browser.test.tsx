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
  await expect.element(amount).toBeVisible();
}
const amount = page.getByRole("textbox", { name: "Amount owed, from the bank" });
const bankOwes = page.getByRole("checkbox", { name: "The bank owes you this amount" });
const match = page.getByText("The balances match");

test("a balance copied with its minus is what's owed", async () => {
  await open({ clearedBalance: -120_00, bank: null });
  await userEvent.fill(amount, "−$120.00");
  await expect.element(match).toBeVisible();
  await expect.element(bankOwes).not.toBeChecked();
});

test("an overpaid card's balance from the bank is ticked as owed to you", async () => {
  await open({ clearedBalance: 50_00, bank: { balance: 50_00, at: null, name: "Fake bank" } });
  await expect.element(amount).toHaveValue("50.00");
  await expect.element(bankOwes).toBeChecked();
  await expect.element(page.getByText("Fake bank gave $50.00 as owed to you.")).toBeVisible();
  await expect.element(match).toBeVisible();
});
