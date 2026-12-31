/** Adding groups or categories one after another, faster than they save. */
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { NAME_MAX } from "../../domain/limits";
import "../styles.css";
import { AddForm } from "./AddForm";

const field = () => page.getByRole("textbox", { name: "Category name" });

/** Each name's save, to finish or fail when the test says. */
async function renderForm() {
  const saves: PromiseWithResolvers<void>[] = [];
  const onAdd = vi.fn((_name: string) => {
    const save = Promise.withResolvers<void>();
    saves.push(save);
    return save.promise;
  });
  await render(<AddForm field="Category name" onAdd={onAdd} onClose={() => {}} />);
  return { saves, onAdd };
}

test("a name typed and added while the last one saves is whole", async () => {
  const { saves, onAdd } = await renderForm();
  await userEvent.keyboard("Travel{Enter}");
  await expect.element(field()).toHaveValue("");
  await userEvent.keyboard("Books{Enter}Den");
  expect(onAdd.mock.calls).toEqual([["Travel"], ["Books"]]);
  for (const save of saves) save.resolve();
  await userEvent.keyboard("tist");
  await expect.element(field()).toHaveValue("Dentist");
});

test("a name that couldn't be added comes back, unless the next one is being typed", async () => {
  const { saves } = await renderForm();
  await userEvent.keyboard("Travel{Enter}");
  saves[0]!.reject(new Error("No connection"));
  await expect.element(field()).toHaveValue("Travel");
  await userEvent.keyboard("{Enter}Books");
  saves[1]!.reject(new Error("No connection"));
  await userEvent.keyboard(" and music");
  await expect.element(field()).toHaveValue("Books and music");
});

test("a name stops at the limit and says so, until it's added", async () => {
  const { onAdd } = await renderForm();
  await field().fill("a".repeat(NAME_MAX + 20));
  await expect.element(page.getByRole("alert")).toHaveTextContent("Maximum 100 characters");
  await expect.element(field()).toHaveAccessibleDescription("Maximum 100 characters");
  await userEvent.keyboard("{Enter}");
  expect(onAdd).toHaveBeenCalledExactlyOnceWith("a".repeat(NAME_MAX));
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
});
