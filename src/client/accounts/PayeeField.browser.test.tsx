/** The payee field in a real browser: it must never change a name by itself, unlike React Aria's own combo box. */
import { useState } from "react";
import { describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../styles.css";
import { PayeeInput } from "./PayeeField";

const payees = ["Costco", "Costco Gas", "Starbucks"].map((name) => ({ id: name.toLowerCase(), name }));

function Harness({ loaded = true }: { loaded?: boolean }) {
  const [value, setValue] = useState("");
  const [known, setKnown] = useState<string[]>([]);
  const [saved, setSaved] = useState("");
  return (
    <form
      className="flex w-64 flex-col gap-4 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(value);
      }}
    >
      <PayeeInput
        payees={loaded ? payees : undefined}
        value={value}
        onChange={setValue}
        onKnown={(p) => setKnown((all) => [...all, p.name])}
      />
      <input aria-label="Amount" />
      <button type="submit">Save the form</button>
      <p data-testid="known">{known.join("|")}</p>
      <p data-testid="saved">{saved}</p>
    </form>
  );
}

const field = () => page.getByRole("combobox", { name: "Payee" });
const option = (name: string) => page.getByRole("option", { name, exact: true });
const known = () => page.getByTestId("known");

async function type(text: string, loaded = true) {
  const { rerender } = await render(<Harness loaded={loaded} />);
  await userEvent.click(field());
  await userEvent.keyboard(text);
  return { load: () => rerender(<Harness />) };
}

describe("payee field", () => {
  test("asks a phone's keyboard to start with a capital", async () => {
    await render(<Harness />);
    await expect.element(field()).toHaveAttribute("autocapitalize", "sentences");
  });

  test("offers payees used before, and a click chooses one", async () => {
    await type("cos");
    await expect.element(option("Costco Gas")).toBeVisible();
    await userEvent.click(option("Costco Gas"));
    await expect.element(field()).toHaveValue("Costco Gas");
    await expect.element(known()).toMatchTextContent("Costco Gas");
    // The list is gone, so Enter saves the form.
    await expect.element(page.getByRole("listbox")).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByTestId("saved")).toMatchTextContent("Costco Gas");
  });

  test("Tab keeps a new name as typed, even with the pointer resting on the list", async () => {
    await type("cos");
    await userEvent.hover(option("Costco"));
    await userEvent.keyboard("{Tab}");
    await expect.element(field()).toHaveValue("cos");
    await expect.element(known()).toMatchTextContent("");
    await expect.element(page.getByRole("textbox", { name: "Amount" })).toHaveFocus();
  });

  test("the arrow keys and Tab choose one", async () => {
    await type("cos{ArrowDown}{ArrowDown}{Tab}");
    await expect.element(field()).toHaveValue("Costco Gas");
  });

  test("Enter saves the form with the name as typed", async () => {
    await type("cos{Enter}");
    await expect.element(page.getByTestId("saved")).toMatchTextContent("cos");
  });

  test("Enter on a highlighted payee chooses it without saving", async () => {
    await type("sta{ArrowDown}{Enter}");
    await expect.element(field()).toHaveValue("Starbucks");
    await expect.element(page.getByTestId("saved")).toMatchTextContent("");
  });

  test("a whole name typed by hand is known, whatever its capitals", async () => {
    await type("costco{Tab}");
    await expect.element(known()).toMatchTextContent("Costco");
    await expect.element(field()).toHaveValue("costco");
  });

  describe("when the payees load after someone starts typing", () => {
    test("the list opens then, and works by keyboard", async () => {
      const { load } = await type("sta", false);
      await expect.element(page.getByRole("listbox")).not.toBeInTheDocument();
      await load();
      await expect.element(option("Starbucks")).toBeVisible();
      await userEvent.keyboard("{ArrowDown}{Enter}");
      await expect.element(field()).toHaveValue("Starbucks");
      await expect.element(known()).toMatchTextContent("Starbucks");
    });

    test("a whole name typed before then is known, and the list stays closed once the field is left", async () => {
      const { load } = await type("costco{Tab}", false);
      await expect.element(known()).toMatchTextContent("");
      await load();
      await expect.element(known()).toMatchTextContent("Costco");
      await expect.element(page.getByRole("listbox")).not.toBeInTheDocument();
      await expect.element(page.getByRole("textbox", { name: "Amount" })).toHaveFocus();
    });
  });

  test("the list stays in its box when there's little room, and scrolls", async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, name: `New payee ${i}` }));
    // Narrower than the window, as in the app. In one as wide, the list sticks out past the edge, the page scrolls to
    // show the highlighted payee, and React Aria closes the list.
    await render(
      <div className="w-64 p-4">
        <PayeeInput payees={many} value="new" onChange={() => {}} />
      </div>,
    );
    await userEvent.click(field());
    await userEvent.keyboard("{ArrowDown}");
    const list = page.getByRole("listbox");
    await expect.element(list).toBeVisible();
    const box = list.element().parentElement!;
    // React Aria sets this to the room there is, such as above a phone's keyboard.
    box.style.maxHeight = "120px";
    expect(list.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(box.getBoundingClientRect().bottom);
    expect(list.element().scrollHeight).toBeGreaterThan(list.element().clientHeight);
  });
});
