/** A report's date field in a real browser, whose date input gives a whole date for a half-typed year. */
import { useState } from "react";
import { describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../styles.css";
import { RangeDate } from "./RangeDate";

function Harness() {
  const [value, setValue] = useState("2026-01-01");
  const [applied, setApplied] = useState<string[]>([]);
  return (
    <div>
      <RangeDate
        label="From"
        value={value}
        onChange={(date) => {
          setValue(date);
          setApplied((all) => [...all, date]);
        }}
      />
      <button type="button">Elsewhere</button>
      <p data-testid="applied">{applied.join("|")}</p>
    </div>
  );
}

const field = () => page.getByLabelText("From");
const applied = () => page.getByTestId("applied");

/** Changes the date twice from the keyboard, each a whole date, and gives what the field then holds. */
async function typeDate() {
  await render(<Harness />);
  await userEvent.click(field(), { position: { x: 18, y: 22 } });
  // Which part comes first depends on the computer's settings; stepping it works for any of them.
  await userEvent.keyboard("{ArrowUp}{ArrowUp}");
  await expect.element(field()).not.toHaveValue("2026-01-01");
  return (field().element() as HTMLInputElement).value;
}

describe("a report's date", () => {
  test("typing applies nothing until Enter, then only the finished date", async () => {
    const typed = await typeDate();
    await expect.element(applied()).toMatchTextContent(/^$/);
    await userEvent.keyboard("{Enter}");
    await expect.element(applied()).toMatchTextContent(new RegExp(`^${typed}$`));
  });

  test("leaving the field applies what was typed, once", async () => {
    const typed = await typeDate();
    await userEvent.click(page.getByRole("button", { name: "Elsewhere" }));
    await expect.element(applied()).toMatchTextContent(new RegExp(`^${typed}$`));
  });

  test("a date set without typing, as the calendar does, applies straight away", async () => {
    await render(<Harness />);
    await userEvent.fill(field(), "2025-06-01");
    await expect.element(applied()).toMatchTextContent(/^2025-06-01$/);
  });

  test("a date left unfinished goes back to the range's own", async () => {
    await render(<Harness />);
    await userEvent.click(field(), { position: { x: 18, y: 22 } });
    await userEvent.keyboard("{Backspace}");
    await expect.element(field()).toHaveValue("");
    await userEvent.click(page.getByRole("button", { name: "Elsewhere" }));
    await expect.element(field()).toHaveValue("2026-01-01");
    await expect.element(applied()).toMatchTextContent(/^$/);
  });
});
