/** Ctrl-Z on the page, with real keys and focus: when it undoes a change, and when it's left to a field or dialog. */
import { beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { rememberChange, useUndoKey } from "./undoKey";

const undo = vi.fn<(activityId: string) => void>();
const redo = vi.fn<(activityIds: string[]) => void>();

function Harness({ dialog = false }: { dialog?: boolean }) {
  useUndoKey("p1", undo, redo);
  return (
    <>
      <input aria-label="Search" />
      <input aria-label="Amount" />
      <input type="checkbox" aria-label="Costco" />
      {dialog && (
        <div role="dialog" aria-label="Open dialog">
          <button type="button">Close</button>
        </div>
      )}
    </>
  );
}

beforeEach(() => {
  undo.mockClear();
  redo.mockClear();
  rememberChange("p1", ["change"]);
});

const ctrlZ = () => userEvent.keyboard("{Control>}z{/Control}");
const search = () => page.getByRole("textbox", { name: "Search" });

test("a field that's been typed in keeps the keys for its own text", async () => {
  await render(<Harness />);
  await userEvent.click(search());
  await userEvent.keyboard("cost");
  await ctrlZ();
  await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
  expect(undo).not.toHaveBeenCalled();
  expect(redo).not.toHaveBeenCalled();
});

test("a field that's only focused doesn't, nor one typed in before the focus moved", async () => {
  await render(<Harness />);
  await userEvent.click(search());
  await ctrlZ();
  expect(undo).toHaveBeenCalledTimes(1);

  await userEvent.keyboard("cost");
  await userEvent.click(page.getByRole("textbox", { name: "Amount" }));
  await ctrlZ();
  expect(undo).toHaveBeenCalledTimes(2);
  await userEvent.click(search());
  await ctrlZ();
  expect(undo).toHaveBeenCalledTimes(3);
});

test("a checkbox just ticked isn't a field with text", async () => {
  await render(<Harness />);
  await userEvent.click(page.getByRole("checkbox", { name: "Costco" }));
  await ctrlZ();
  expect(undo.mock.calls).toEqual([["change"]]);
});

test("nothing is undone behind an open dialog", async () => {
  await render(<Harness dialog />);
  await ctrlZ();
  expect(undo).not.toHaveBeenCalled();
});
