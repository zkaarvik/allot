/** Typing assigned amounts on a phone, whose number pad has no Enter, + or −: the keys above it. */
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { type Cents, cents } from "../../domain/money";
import { PlanSettingsContext } from "../lib/planSettings";
import "../styles.css";
import { AssignedField } from "./AssignedField";

beforeEach(() => page.viewport(400, 800));

function Harness({ groceries = 0 }: { groceries?: number }) {
  const [assigned, setAssigned] = useState<Record<string, Cents>>({
    Groceries: cents(groceries),
    "Dining out": cents(0),
  });
  return (
    <PlanSettingsContext.Provider value={{ currency: "CAD", timeZone: "America/Vancouver" }}>
      {Object.entries(assigned).map(([name, amount]) => (
        <AssignedField
          key={name}
          categoryId={name}
          categoryName={name}
          assigned={amount}
          onAssign={(next) => setAssigned((all) => ({ ...all, [name]: next }))}
        />
      ))}
    </PlanSettingsContext.Provider>
  );
}

const field = (name: string) => page.getByRole("textbox", { name: `Assigned to ${name}` });
const keys = () => page.getByRole("group", { name: "Amount keys" });
const press = (name: string) => userEvent.click(keys().getByRole("button", { name }));

test("Next saves and goes to the next category, and Save finishes", async () => {
  await render(<Harness />);
  await expect.element(keys()).not.toBeInTheDocument();
  await userEvent.click(field("Groceries"));
  await userEvent.keyboard("300");
  await press("Next");
  await expect.element(field("Dining out")).toHaveFocus();
  await expect.element(field("Groceries")).toHaveValue("$300.00");
  await press("Save");
  await expect.element(keys()).not.toBeInTheDocument();
  await expect.element(field("Dining out")).toHaveValue("$0.00");
});

test("the field itself is as tall as a row, so a tap near its edge can't reach the one beside it", async () => {
  await render(<Harness />);
  expect(field("Groceries").element().getBoundingClientRect().height).toBe(44);
});

test("a long amount takes the room it needs from the name, and isn't cut off", async () => {
  const row = (assigned: number) => (
    <PlanSettingsContext.Provider value={{ currency: "CAD", timeZone: "America/Vancouver" }}>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(90px,min-content)]">
        <span className="col-start-1 row-start-1">Groceries</span>
        <AssignedField
          key={assigned}
          className="col-start-2 row-start-1"
          categoryId="groceries"
          categoryName="Groceries"
          assigned={cents(assigned)}
          onAssign={() => {}}
        />
      </div>
    </PlanSettingsContext.Provider>
  );
  const { rerender } = await render(row(300_00));
  expect(field("Groceries").element().getBoundingClientRect().width).toBe(90);
  for (const assigned of [12_345_67, -123_456_78]) {
    await rerender(row(assigned));
    const input = field("Groceries").element();
    expect(input.getBoundingClientRect().width).toBeGreaterThan(90);
    expect(input.scrollWidth).toBeLessThanOrEqual(input.clientWidth);
  }
});

test("+ and − change what's there, showing what it comes to", async () => {
  await render(<Harness />);
  await userEvent.click(field("Groceries"));
  await userEvent.keyboard("300");
  await press("Save");

  for (const [key, typed, sum, total] of [
    ["Add to the amount", "50", "300.00+50", "$350.00"],
    ["Take off the amount", "25", "350.00-25", "$325.00"],
  ] as const) {
    await userEvent.click(field("Groceries"));
    await press(key);
    // The field kept the focus, so typing goes on in it.
    await userEvent.keyboard(typed);
    await expect.element(field("Groceries")).toHaveValue(sum);
    await expect.element(keys().getByText(total)).toBeVisible();
    await press("Save");
    await expect.element(field("Groceries")).toHaveValue(total);
  }
});

test("a sign typed over an amount goes after it, and any other key replaces it", async () => {
  await render(<Harness groceries={300_00} />);
  for (const [typed, shown, total] of [
    ["+50", "300.00+50", "$350.00"],
    ["-400", "350.00-400", "−$50.00"],
    // From below zero, the amount's own minus sign isn't taken for a sum.
    ["+10", "-50.00+10", "−$40.00"],
    ["*2", "-40.00*2", "−$80.00"],
    ["{End}+5", "-80.00+5", "−$75.00"],
    ["{Backspace}-5", "-75.00-5", "−$80.00"],
    ["120", "120", "$120.00"],
  ] as const) {
    await userEvent.click(field("Groceries"));
    await userEvent.keyboard(typed);
    await expect.element(field("Groceries")).toHaveValue(shown);
    await userEvent.keyboard("{Enter}");
    await expect.element(field("Groceries")).toHaveValue(total);
  }
});

test("a sign goes to the end wherever the cursor is, and typing goes on after it", async () => {
  await render(<Harness groceries={300_00} />);
  for (const [typed, shown, total] of [
    ["{Home}+10", "300.00+10", "$310.00"],
    ["{Home}{ArrowRight}-20", "310.00-20", "$290.00"],
    // Over part of the amount, and in a sum that's already there.
    ["{Home}{Shift>}{ArrowRight}{/Shift}+5", "290.00+5", "$295.00"],
    ["+5{Home}-400", "295.00+5-400", "−$100.00"],
    ["{Home}-10", "-100.00-10", "−$110.00"],
    // Over an amount just typed, all of it selected again.
    ["120{Shift>}{Home}{/Shift}+5", "120+5", "$125.00"],
  ] as const) {
    await userEvent.click(field("Groceries"));
    await userEvent.keyboard(typed);
    await expect.element(field("Groceries")).toHaveValue(shown);
    await userEvent.keyboard("{Enter}");
    await expect.element(field("Groceries")).toHaveValue(total);
  }

  // The key above a phone's number pad does the same.
  await userEvent.click(field("Groceries"));
  await userEvent.keyboard("{Home}");
  await press("Add to the amount");
  await userEvent.keyboard("10");
  await expect.element(field("Groceries")).toHaveValue("125.00+10");
});

test("a sign typed in a field holding nothing stands by itself", async () => {
  await render(<Harness />);
  await userEvent.click(field("Groceries"));
  await userEvent.keyboard("-20");
  await expect.element(field("Groceries")).toHaveValue("-20");
  await userEvent.keyboard("{Enter}");
  await expect.element(field("Groceries")).toHaveValue("−$20.00");
});
