/** What the side giving the money will be left with, before the money is moved. */
import { Button } from "react-aria-components";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { type Cents, cents } from "../../domain/money";
import type { MonthCategory } from "../lib/plan";
import { PlanSettingsContext } from "../lib/planSettings";
import "../styles.css";
import { MoveFromRow, MoveMoney, type MoveRequest, type Pot, RowMove } from "./MoveMoney";

const category = (name: string, available: number) => ({ id: name, name, available }) as MonthCategory;
const groceries = category("Groceries", -40_00);
const insurance = category("Car insurance", 180_00);
const transit = category("Transit", 0);

const settings = { currency: "CAD", timeZone: "America/Vancouver" } as const;

async function open(request: MoveRequest) {
  const onMove = vi.fn<(from: Pot, to: Pot, amount: Cents) => void>();
  await render(
    <PlanSettingsContext.Provider value={settings}>
      <MoveMoney request={request} categories={[groceries, insurance, transit]} waiting={cents(100_00)} onMove={onMove}>
        <Button>Open</Button>
      </MoveMoney>
    </PlanSettingsContext.Provider>,
  );
  await userEvent.click(page.getByRole("button", { name: "Open" }));
  return onMove;
}

const amount = () => page.getByRole("textbox", { name: "Amount" });
const option = (name: string) => page.getByRole("option", { name });

test("moving says what the category will be left with, and still moves any amount", async () => {
  const from: Pot = { kind: "category", category: insurance };
  const onMove = await open({ fixed: from, direction: "from", amount: cents(180_00) });
  await expect.element(page.getByText("Car insurance will be left with $0.00")).toBeVisible();
  await amount().fill("5000");
  await expect.element(page.getByText("Car insurance will be left with −$4,820.00")).toBeVisible();
  await amount().fill("");
  await expect.element(page.getByText(/will be left/)).not.toBeInTheDocument();
  await amount().fill("5000");
  await userEvent.click(option("Transit $0.00"));
  expect(onMove).toHaveBeenCalledExactlyOnceWith(from, { kind: "category", category: transit }, cents(5000_00));
});

test("an amount that can't be moved is said to be too large, not an amount, or not above zero", async () => {
  const onMove = await open({
    fixed: { kind: "category", category: insurance },
    direction: "from",
    amount: cents(180_00),
  });
  for (const [text, problem] of [
    ["99999999999999", '"99999999999999" is too large. Type one such as 12.50.'],
    ["abc", '"abc" isn\'t an amount. Type one such as 12.50.'],
    ["0", "Type an amount above $0.00."],
    ["", "Type an amount above $0.00."],
  ] as const) {
    await amount().fill(text);
    await userEvent.click(option("Transit $0.00"));
    await expect.element(page.getByText(problem, { exact: true })).toBeVisible();
  }
  await amount().fill("5");
  await expect.element(page.getByText("Type an amount above $0.00.", { exact: true })).not.toBeInTheDocument();
  expect(onMove).not.toHaveBeenCalled();
});

test("Enter in the amount goes to the list, where Enter moves the money", async () => {
  const to: Pot = { kind: "category", category: groceries };
  const onMove = await open({ fixed: to, direction: "to", amount: cents(40_00) });
  await amount().fill("0");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Type an amount above $0.00.", { exact: true })).toBeVisible();
  await expect.element(amount()).toHaveFocus();

  await amount().fill("30");
  // Held down, so it repeats once the list has the focus.
  await userEvent.keyboard("{Enter>3/}");
  await expect.element(option("Waiting for a job $100.00 will be left with $70.00")).toHaveFocus();
  await expect.element(page.getByText("Type an amount above $0.00.", { exact: true })).not.toBeInTheDocument();
  expect(onMove).not.toHaveBeenCalled();

  await userEvent.keyboard("{ArrowDown}{Enter}");
  expect(onMove).toHaveBeenCalledExactlyOnceWith({ kind: "category", category: insurance }, to, cents(30_00));
});

test("assigning says what will be left waiting for a job", async () => {
  await open({ fixed: { kind: "waiting" }, direction: "from", amount: cents(100_00) });
  await amount().fill("250");
  await expect.element(page.getByText("−$150.00 will be left waiting for a job")).toBeVisible();
});

test("covering says what each category would be left with", async () => {
  await open({ fixed: { kind: "category", category: groceries }, direction: "to", amount: cents(40_00) });
  await expect.element(option("Waiting for a job $100.00 will be left with $60.00")).toBeVisible();
  await expect.element(option("Car insurance $180.00 will be left with $140.00")).toBeVisible();
  await expect.element(option("Transit $0.00 will be left with −$40.00")).toBeVisible();
  await amount().fill("30");
  await expect.element(option("Car insurance $180.00 will be left with $150.00")).toBeVisible();
});

test("a row's control isn't drawn again for new figures, but moves the latest", async () => {
  const drawn = vi.fn<() => void>();
  function Control() {
    drawn();
    return <Button>Open</Button>;
  }
  const control = <Control />;
  const onMove = vi.fn<(from: Pot, to: Pot, amount: Cents) => void>();
  const row = (available: number) => {
    const from: Pot = { kind: "category", category: category("Car insurance", available) };
    return (
      <PlanSettingsContext.Provider value={settings}>
        <RowMove
          value={{
            request: { fixed: from, direction: "from", amount: cents(available) },
            categories: [transit],
            waiting: cents(0),
            onMove,
          }}
        >
          <MoveFromRow>{control}</MoveFromRow>
        </RowMove>
      </PlanSettingsContext.Provider>
    );
  };
  const { rerender } = await render(row(180_00));
  const before = drawn.mock.calls.length;
  await rerender(row(75_00));
  expect(drawn).toHaveBeenCalledTimes(before);
  await userEvent.click(page.getByRole("button", { name: "Open" }));
  await expect.element(amount()).toHaveValue("75.00");
  await userEvent.click(option("Transit $0.00"));
  expect(onMove.mock.calls[0]?.[2]).toBe(75_00);
});
