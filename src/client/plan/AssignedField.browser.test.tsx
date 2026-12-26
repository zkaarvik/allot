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

function Harness() {
  const [assigned, setAssigned] = useState<Record<string, Cents>>({ Groceries: cents(0), "Dining out": cents(0) });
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

test("+ and − change what's there, showing what it comes to", async () => {
  await render(<Harness />);
  await userEvent.click(field("Groceries"));
  await userEvent.keyboard("300");
  await press("Save");

  for (const [key, typed, total] of [
    ["Add to the amount", "50", "$350.00"],
    ["Take off the amount", "25", "$325.00"],
  ] as const) {
    await userEvent.click(field("Groceries"));
    await press(key);
    // The field kept the focus, so typing goes on in it.
    await userEvent.keyboard(typed);
    await expect.element(keys().getByText(total)).toBeVisible();
    await press("Save");
    await expect.element(field("Groceries")).toHaveValue(total);
  }
});
