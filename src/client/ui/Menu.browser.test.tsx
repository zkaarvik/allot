/** Right-clicking what a menu is about, instead of pressing its button. */
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../styles.css";
import { ActionItem, ActionMenu, MenuArea } from "./Menu";
import { MoreButton } from "./MoreButton";

beforeEach(() => page.viewport(900, 700));

function Row({ name, onChoose, isDisabled }: { name: string; onChoose: (what: string) => void; isDisabled?: boolean }) {
  return (
    <MenuArea isDisabled={isDisabled} data-testid={name} className="flex h-11 w-[600px] items-center">
      <span>{name}</span>
      <input aria-label={`Amount for ${name}`} data-testid={`${name} field`} />
      <ActionMenu label={name} trigger={<MoreButton label={`Change ${name}`} />}>
        <ActionItem onAction={() => onChoose(`Rename ${name}`)}>Rename</ActionItem>
        <ActionItem onAction={() => onChoose(`Hide ${name}`)}>Hide</ActionItem>
      </ActionMenu>
    </MenuArea>
  );
}

function Rows() {
  const [chosen, setChosen] = useState("nothing");
  return (
    <>
      <Row name="Groceries" onChoose={setChosen} />
      <Row name="Transit" onChoose={setChosen} />
      <Row name="Gifts" onChoose={setChosen} isDisabled />
      <p data-testid="chosen">{chosen}</p>
    </>
  );
}

const menu = (name: string) => page.getByRole("menu", { name });

test("a right click opens the menu at the pointer, and its items work", async () => {
  await render(<Rows />);
  const row = page.getByTestId("Groceries");
  await userEvent.click(row, { button: "right", position: { x: 400, y: 20 } });
  await expect.element(menu("Groceries")).toBeVisible();
  const at = row.element().getBoundingClientRect();
  await expect
    .poll(() => Math.abs(menu("Groceries").element().getBoundingClientRect().left - at.left - 400))
    .toBeLessThan(12);
  await userEvent.click(page.getByRole("menuitem", { name: "Hide" }));
  await expect.element(menu("Groceries")).not.toBeInTheDocument();
  await expect.element(page.getByTestId("chosen")).toHaveTextContent("Hide Groceries");
});

test("the keyboard works in it, and Escape closes it", async () => {
  await render(<Rows />);
  await userEvent.click(page.getByTestId("Groceries"), { button: "right", position: { x: 400, y: 20 } });
  await expect.element(menu("Groceries")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(menu("Groceries")).not.toBeInTheDocument();
});

test("a right click on another row moves the menu there", async () => {
  await render(<Rows />);
  await userEvent.click(page.getByTestId("Transit"), { button: "right", position: { x: 400, y: 20 } });
  await expect.element(menu("Transit")).toBeVisible();
  // The menu covers the page, so this is forced through to the row above.
  await userEvent.click(page.getByTestId("Groceries"), { button: "right", position: { x: 400, y: 20 }, force: true });
  await expect.element(menu("Groceries")).toBeVisible();
  await expect.element(menu("Transit")).not.toBeInTheDocument();
});

test("a field keeps the browser's menu, and so does a row that's turned off", async () => {
  await render(<Rows />);
  await userEvent.click(page.getByTestId("Groceries field"), { button: "right" });
  await userEvent.click(page.getByTestId("Gifts"), { button: "right", position: { x: 400, y: 20 } });
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
});

test.each(["right click", "button"])("pressing outside a menu opened by a %s lights up none of it", async (how) => {
  await render(<Rows />);
  if (how === "button") await userEvent.click(page.getByRole("button", { name: "Change Groceries" }));
  else await userEvent.click(page.getByTestId("Groceries"), { button: "right", position: { x: 400, y: 20 } });
  const open = page.getByRole("menu");
  await expect.element(open).toBeVisible();
  await expect.poll(() => open.element().contains(document.activeElement)).toBe(true);
  // Held down for a moment, since the menu only closes when the button comes up.
  let lit = -1;
  const look = () => (lit = document.querySelectorAll("[role=menuitem][data-focused]").length);
  document.addEventListener("pointerup", look, { capture: true, once: true });
  await userEvent.click(page.getByTestId("chosen"), { position: { x: 700, y: 10 }, delay: 150, force: true });
  expect(lit).toBe(0);
  await expect.element(open).not.toBeInTheDocument();
});
