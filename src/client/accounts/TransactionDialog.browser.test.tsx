/** A new transaction's amount on a small phone, and closing a new or saved one on a phone and on a wider screen. */
import { useState } from "react";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { meQuery } from "../lib/queries";
import { smallPlan } from "../test/plan";
import { account, button, press, showScreen, today } from "../test/screen";
import { TransactionDialog } from "./TransactionDialog";
import { newDraft, type TransactionDraft } from "./transactionForm";

type Me = Awaited<ReturnType<NonNullable<typeof meQuery.queryFn>>>;

const saved: TransactionDraft = { ...newDraft("a1", today), id: "t1", amount: "8.25", payee: "Safeway" };

function Screen() {
  const [draft, setDraft] = useState<TransactionDraft | null>(null);
  return (
    <>
      <button onClick={() => setDraft(newDraft("a1", today))}>Open</button>
      <button onClick={() => setDraft(saved)}>Open saved</button>
      <TransactionDialog
        planId="p1"
        draft={draft}
        accounts={[account("a1", "Chequing"), account("a2", "Savings")]}
        groups={[]}
        onClose={() => setDraft(null)}
      />
    </>
  );
}

const amount = page.getByRole("textbox", { name: "Amount" });
const ask = page.getByRole("dialog", { name: "Discard the transaction?" });

async function open(width: number, opener = "Open") {
  await page.viewport(width, 800);
  await showScreen(Screen, {
    at: "",
    answers: {
      ...smallPlan([]).answers,
      "GET /api/me": () =>
        ({
          user: { id: "u1", name: "Robin", email: "robin@example.com" },
          household: { name: "", bankCountry: "CA", timeZone: "America/Vancouver", importDailyLimit: true },
          plans: [],
          defaultPlanId: null,
        }) satisfies Me,
    },
  });
  await press(button(opener));
  await expect.element(amount).toBeVisible();
}

/** A press beside the dialog, on what's behind it. */
const pressOutside = () => userEvent.click(document.querySelector(".app-dialog")!, { position: { x: 5, y: 5 } });

test("on a phone, closing a new transaction with something typed in it asks first", async () => {
  await open(390);
  await userEvent.fill(amount, "12.50");
  await press(button("Close"));
  await press(ask.getByRole("button", { name: "Keep editing" }));
  await expect.element(ask).not.toBeInTheDocument();
  await expect.element(amount).toHaveValue("12.50");

  // Escape goes the same way as a tap outside.
  await userEvent.keyboard("{Escape}");
  await press(ask.getByRole("button", { name: "Discard" }));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

  await press(button("Open"));
  await expect.element(amount).toHaveValue("");
});

test("on a phone, closing a new transaction with nothing typed doesn't ask", async () => {
  await open(390);
  await press(button("Close"));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

test("on a wider screen, a press outside a new transaction with something typed in it asks first", async () => {
  await open(1000);
  await userEvent.fill(amount, "12.50");
  await pressOutside();
  await press(ask.getByRole("button", { name: "Keep editing" }));
  await expect.element(ask).not.toBeInTheDocument();
  await expect.element(amount).toHaveValue("12.50");
});

for (const width of [390, 1000]) {
  test(`${width} px wide, closing a saved transaction asks only once it's changed`, async () => {
    const memo = page.getByRole("textbox", { name: "Memo" });
    await open(width, "Open saved");
    await pressOutside();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await press(button("Open saved"));
    await userEvent.fill(memo, "For the weekend");
    await pressOutside();
    const discard = page.getByRole("dialog", { name: "Discard the changes?" });
    await press(discard.getByRole("button", { name: "Keep editing" }));
    await expect.element(memo).toHaveValue("For the weekend");
    await pressOutside();
    await press(discard.getByRole("button", { name: "Discard" }));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });
}

test("on a wider screen, Cancel closes a new transaction at once", async () => {
  await open(1000);
  await userEvent.fill(amount, "12.50");
  await press(button("Cancel"));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

test.each([
  [320, "12345.67"],
  [360, "1234.56"],
  [375, "12345.67"],
])("on a phone %i px wide, the whole of %s shows", async (width, typed) => {
  await open(width);
  await userEvent.fill(amount, typed);
  const { scrollWidth, clientWidth } = amount.element();
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
});
