/**
 * The category picker in a real browser. Its choosing on Tab, Enter and a click away, and its
 * highlight, work around React Aria's own behaviour (see the notes in fields.tsx), so these tests use
 * real keys and pointer moves from Playwright and would catch a React Aria upgrade that breaks them.
 */
import { useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { PlanSettingsContext } from "../lib/planSettings";
import type { CategoryGroup } from "../lib/register";
import "../styles.css";
import { TypedPicker } from "./fields";

// Narrower is a phone, which chooses from a sheet instead (CategorySheet.tsx).
beforeEach(() => page.viewport(1000, 800));

const category = (id: string, name: string) => ({ id, name, role: null, hidden: false });
const groups = [
  {
    id: "g-bills",
    name: "Bills",
    system: null,
    hidden: false,
    categories: [category("rent", "Rent"), category("phone", "Phone and internet")],
  },
  {
    id: "g-everyday",
    name: "Everyday",
    system: null,
    hidden: false,
    categories: [category("groceries", "Groceries"), category("coffee", "Coffee"), category("climbing", "Climbing")],
  },
] as unknown as CategoryGroup[];
const names = new Map(groups.flatMap((g) => g.categories.map((c) => [c.id, c.name])));

const available = new Map([
  ["groceries", 21_450],
  ["coffee", -1_250],
  ["climbing", 0],
]);

/** The picker, starting on Rent, with a field after it to Tab to and a button to click away to. */
function Harness({ autoFocus, amounts = available }: { autoFocus?: boolean; amounts?: ReadonlyMap<string, number> }) {
  const [value, setValue] = useState<string | null>("rent");
  return (
    // The app's own layout and styles, so the list opens below the field as it does in the app,
    // clear of the button to click away to.
    <PlanSettingsContext.Provider value={{ currency: "CAD", timeZone: "America/Vancouver" }}>
      <div className="flex items-start gap-8 p-4">
        <div className="flex w-64 flex-col gap-4">
          <TypedPicker
            groups={groups}
            available={amounts}
            value={value}
            onChange={setValue}
            label="Category"
            autoFocus={autoFocus}
          />
          <input aria-label="Amount" />
        </div>
        <div className="flex flex-col gap-4">
          <button type="button" data-testid="elsewhere">
            Somewhere else
          </button>
          <p data-testid="chosen">{value ? names.get(value) : "none"}</p>
        </div>
      </div>
    </PlanSettingsContext.Provider>
  );
}

const picker = () => page.getByRole("combobox", { name: "Category" });
const chosen = () => page.getByTestId("chosen");
// While the list is open, React Aria hides everything else from screen readers, so this is found by
// its test id rather than its role.
const elsewhere = () => page.getByTestId("elsewhere");
const option = (name: string) => page.getByRole("option", { name: new RegExp(`^${name}`) });

/** The items drawn with a highlight (any background colour), by name. */
function highlighted(): string[] {
  return [...document.querySelectorAll<HTMLElement>("[role=option]")]
    .filter((o) => getComputedStyle(o).backgroundColor !== "rgba(0, 0, 0, 0)")
    .map((o) => o.querySelector("span")?.textContent ?? "");
}

/** Puts the cursor in the picker (which opens the list) and types, one key at a time. */
async function typeInPicker(text: string) {
  await userEvent.click(picker());
  await userEvent.keyboard(text);
}

describe("category picker", () => {
  test("typing over the chosen name keeps every letter and chooses nothing yet", async () => {
    await render(<Harness />);
    await typeInPicker("gro");
    await expect.element(picker()).toHaveValue("gro");
    await expect.element(chosen()).toMatchTextContent("Rent");
  });

  test("typing over the chosen name after moving in from another field keeps every letter", async () => {
    await render(<Harness />);
    await userEvent.click(page.getByLabelText("Amount"));
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}gro");
    await expect.element(picker()).toHaveValue("gro");
  });

  test("in a row just opened on its category, the first letter typed highlights the first match", async () => {
    await render(<Harness autoFocus />);
    await expect.element(picker()).toHaveFocus();
    await userEvent.keyboard("o");
    await expect.poll(() => highlighted()).toEqual(["Phone and internet"]);
    const optionId = option("Phone and internet").element().id;
    await expect.element(picker()).toHaveAttribute("aria-activedescendant", optionId);
    await userEvent.keyboard("{Tab}");
    await expect.element(chosen()).toMatchTextContent("Phone and internet");
  });

  test("each category says what it has available, once that's read", async () => {
    const screen = await render(<Harness amounts={new Map()} />);
    await userEvent.click(picker());
    await expect.element(option("Groceries")).toMatchTextContent(/^GroceriesEveryday$/);
    await screen.rerender(<Harness />);
    await expect.element(option("Groceries")).toMatchTextContent("$214.50 available");
    await expect.element(option("Coffee")).toMatchTextContent("−$12.50 available");
    await expect.element(option("Climbing")).toMatchTextContent("$0.00 available");
  });

  test("in a row just opened on its category, the list is open, with nothing chosen yet", async () => {
    await render(<Harness autoFocus />);
    await expect.element(option("Groceries")).toBeVisible();
    await userEvent.keyboard("{Tab}");
    await expect.element(page.getByLabelText("Amount")).toHaveFocus();
    await expect.element(chosen()).toMatchTextContent("Rent");
  });

  test("Escape closes only a list that was opened or used, then goes to the row around the field", async () => {
    const onKeyDown = vi.fn();
    await render(
      <div
        onKeyDown={(e) => {
          if (e.key === "Escape") onKeyDown();
        }}
      >
        <Harness autoFocus />
      </div>,
    );
    // Untouched since it opened by itself: one key goes back.
    await expect.element(option("Groceries")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(option("Groceries")).not.toBeInTheDocument();
    expect(onKeyDown).toHaveBeenCalledTimes(1);

    // A click on the field, which still has the focus, opens it again.
    await userEvent.click(picker());
    await expect.element(option("Groceries")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(option("Groceries")).not.toBeInTheDocument();
    await expect.element(picker()).toHaveFocus();
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    await userEvent.keyboard("{Escape}");
    expect(onKeyDown).toHaveBeenCalledTimes(2);
  });

  test("Tab chooses the first match and moves on", async () => {
    await render(<Harness />);
    await typeInPicker("gro");
    await userEvent.keyboard("{Tab}");
    await expect.element(chosen()).toMatchTextContent("Groceries");
    await expect.element(picker()).toHaveValue("Groceries");
    await expect.element(page.getByLabelText("Amount")).toHaveFocus();
  });

  test("Enter chooses the first match and stays in the field", async () => {
    await render(<Harness />);
    await typeInPicker("cof");
    await userEvent.keyboard("{Enter}");
    await expect.element(chosen()).toMatchTextContent("Coffee");
    await expect.element(picker()).toHaveFocus();
  });

  test("clicking away chooses the first match", async () => {
    await render(<Harness />);
    await typeInPicker("cli");
    await userEvent.click(elsewhere());
    await expect.element(chosen()).toMatchTextContent("Climbing");
  });

  test("the arrow keys move the highlight, and Tab chooses it", async () => {
    await render(<Harness />);
    await typeInPicker("o");
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(option("Groceries")).toHaveAttribute("data-focused");
    await userEvent.keyboard("{Tab}");
    await expect.element(chosen()).toMatchTextContent("Groceries");
  });

  test("after the arrow keys, clicking away chooses the highlighted item", async () => {
    await render(<Harness />);
    await typeInPicker("o");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.element(option("Coffee")).toHaveAttribute("data-focused");
    await userEvent.click(elsewhere());
    await expect.element(chosen()).toMatchTextContent("Coffee");
  });

  test("pointing at an item and pressing Tab keeps the current category", async () => {
    await render(<Harness />);
    await userEvent.click(picker());
    await userEvent.hover(option("Coffee"));
    await userEvent.keyboard("{Tab}");
    await expect.element(chosen()).toMatchTextContent("Rent");
    await expect.element(picker()).toHaveValue("Rent");
  });

  test("pointing at an item and pressing Enter keeps the current category", async () => {
    await render(<Harness />);
    await userEvent.click(picker());
    await userEvent.hover(option("Coffee"));
    await userEvent.keyboard("{Enter}");
    await expect.element(chosen()).toMatchTextContent("Rent");
  });

  test("after typing, pointing at an item and pressing Tab chooses the first match", async () => {
    await render(<Harness />);
    await typeInPicker("o");
    await userEvent.hover(option("Coffee"));
    await userEvent.keyboard("{Tab}");
    await expect.element(chosen()).toMatchTextContent("Phone and internet");
  });

  test("while pointing, only the item pointed at is highlighted; moving out shows the first match again", async () => {
    await render(<Harness />);
    await typeInPicker("o");
    await userEvent.hover(option("Coffee"));
    await expect.poll(() => highlighted()).toEqual(["Coffee"]);
    await userEvent.hover(elsewhere());
    await expect.poll(() => highlighted()).toEqual(["Phone and internet"]);
  });

  test("clicking an item chooses it", async () => {
    await render(<Harness />);
    await userEvent.click(picker());
    await userEvent.click(option("Climbing"));
    await expect.element(chosen()).toMatchTextContent("Climbing");
  });

  test("Escape puts the current category back", async () => {
    await render(<Harness />);
    await typeInPicker("gro");
    await userEvent.keyboard("{Escape}");
    await expect.element(picker()).toHaveValue("Rent");
    await expect.element(chosen()).toMatchTextContent("Rent");
  });

  test("Tab with text that matches nothing keeps the current category", async () => {
    await render(<Harness />);
    await typeInPicker("zzz");
    await userEvent.keyboard("{Tab}");
    await expect.element(chosen()).toMatchTextContent("Rent");
  });
});
