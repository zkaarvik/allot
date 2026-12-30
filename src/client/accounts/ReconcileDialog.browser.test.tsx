/** Reconciling: which way round a card's balance is read, and marking transactions cleared in the dialog. */
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { ReconcileView } from "../lib/reconcile";
import type { RegisterPage, RegisterTransaction } from "../lib/register";
import { account, press, showScreen, today, written } from "../test/screen";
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

test("a transaction marked cleared stays in the list, ticked, and can be unticked", async () => {
  const cleared = new Map([
    ["Costco", false],
    ["Earls", false],
  ]);
  const transaction = (payee: string): RegisterTransaction => ({
    id: payee,
    accountId: "a1",
    date: today,
    amount: -10_00,
    payee,
    memo: null,
    status: "posted",
    cleared: "uncleared",
    needsReview: false,
    source: "manual",
    transferAccountId: null,
    transferTransactionId: null,
    transferLines: [],
    lines: [
      { id: `${payee}-line`, transactionId: payee, categoryId: "groceries", amount: -10_00, memo: null, shared: null },
    ],
  });
  const count = () => [...cleared.values()].filter(Boolean).length;
  const sent: unknown[] = [];
  let refused = false;
  const { client } = await showScreen(
    () => <ReconcileDialog planId="p1" account={card} accounts={[card]} isOpen onClose={() => {}} />,
    {
      at: "/accounts/a1",
      answers: {
        "GET /api/plans/p1/accounts/a1/reconcile": () =>
          ({
            clearedBalance: count() * -10_00,
            toReconcile: count(),
            toApprove: 0,
            lastReconciledAt: null,
            lastReconciledBalance: null,
            bank: null,
          }) satisfies ReconcileView,
        "GET /api/plans/p1/transactions": () =>
          ({
            transactions: ["Earls", "Costco"].filter((payee) => !cleared.get(payee)).map(transaction),
            nextCursor: null,
            total: null,
          }) satisfies RegisterPage,
        "PUT /api/plans/p1/transactions/:id/cleared": ({ params, body }) => {
          if (refused) return Response.json({ error: { code: "conflict", message: "Try again." } }, { status: 409 });
          sent.push(body);
          cleared.set(params["id"]!, (body as { cleared: boolean }).cleared);
          return written("Marked.", ["register", "reconcile"], "transaction.cleared");
        },
      },
    },
  );
  const costco = page.getByRole("button", { name: /^Cleared: Costco/ });
  const rows = page.getByRole("region", { name: "Not cleared" }).getByRole("listitem");
  const busy = () => client.isFetching() + client.isMutating();

  await press(costco);
  await expect.element(page.getByRole("button", { name: "Reconcile 1 transaction" })).toBeVisible();
  await expect.poll(busy).toBe(0);
  await expect.element(costco).toHaveAttribute("aria-pressed", "true");
  await expect.element(costco).toHaveFocus();
  await expect.element(rows.nth(1)).toMatchTextContent("Costco");

  // Refused, it goes back to ticked.
  refused = true;
  await press(costco);
  await expect.poll(busy).toBe(0);
  await expect.element(costco).toHaveAttribute("aria-pressed", "true");

  refused = false;
  await press(costco);
  await expect.element(costco).toHaveAttribute("aria-pressed", "false");
  await expect.element(page.getByRole("button", { name: "Reconcile", exact: true })).toBeVisible();
  await expect.poll(busy).toBe(0);
  await expect.element(costco).toHaveAttribute("aria-pressed", "false");
  await expect.element(costco).toHaveFocus();
  expect(rows.elements()).toHaveLength(2);
  expect(sent).toEqual([
    { cleared: true, shown: "uncleared" },
    { cleared: false, shown: "cleared" },
  ]);
});
