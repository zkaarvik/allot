/** Where the focus goes when what has it goes away or turns off, with real focus. */
import { useState } from "react";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { keepFocus, useOpener } from "./focus";

/** Rows that each go when their button is pressed, and a button elsewhere that takes the first one away. */
function Rows({ turnsOff = false }: { turnsOff?: boolean }) {
  const [used, setUsed] = useState<string[]>([]);
  const names = ["Aritzia", "Best Buy", "Costco"];
  return (
    <>
      <ul ref={keepFocus}>
        {names
          .filter((name) => turnsOff || !used.includes(name))
          .map((name) => (
            <li key={name}>
              <button type="button" disabled={used.includes(name)} onClick={() => setUsed([...used, name])}>
                {name}
              </button>
            </li>
          ))}
      </ul>
      <button type="button" onClick={() => setUsed(["Aritzia"])}>
        Elsewhere
      </button>
    </>
  );
}

const button = (name: string) => page.getByRole("button", { name });
const press = async (name: string) => {
  button(name).element().focus();
  await userEvent.keyboard("{Enter}");
};

test.each([false, true])(
  "the next one gets the focus, or the one before the last (turns off: %s)",
  async (turnsOff) => {
    await render(<Rows turnsOff={turnsOff} />);
    await press("Best Buy");
    await expect.element(button("Costco")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(button("Aritzia")).toHaveFocus();
  },
);

test("the focus is left alone when it's somewhere else", async () => {
  await render(<Rows />);
  button("Aritzia").element().focus();
  await press("Elsewhere");
  await expect.element(button("Aritzia")).not.toBeInTheDocument();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await expect.element(button("Elsewhere")).toHaveFocus();
});

function Form() {
  const [open, setOpen] = useState(false);
  const opener = useOpener(open);
  return open ? (
    <input autoFocus aria-label="Name" onKeyDown={(e) => e.key === "Escape" && setOpen(false)} />
  ) : (
    <button ref={opener} type="button" onClick={() => setOpen(true)}>
      Add
    </button>
  );
}

test("closing a form goes back to the button that opened it", async () => {
  await render(<Form />);
  await press("Add");
  await expect.element(page.getByRole("textbox", { name: "Name" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Add")).toHaveFocus();
});
