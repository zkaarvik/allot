/** A field that's full says so, since what's pasted past the limit is dropped. */
import { useState } from "react";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { NAME_MAX } from "../../domain/limits";
import { Field } from "./Field";

function Harness() {
  const [name, setName] = useState("");
  return <Field label="Account name" value={name} onChange={setName} autoFocus />;
}

test("says when the limit is reached, until something is removed", async () => {
  const screen = await render(<Harness />);
  const field = screen.getByRole("textbox", { name: "Account name" });
  await field.fill("a".repeat(NAME_MAX - 1));
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();

  await field.fill("a".repeat(NAME_MAX + 20));
  await expect.element(field).toHaveValue("a".repeat(NAME_MAX));
  await expect.element(screen.getByRole("alert")).toHaveTextContent("The limit is 100 characters.");
  await expect.element(field).toHaveAccessibleDescription("The limit is 100 characters.");

  await userEvent.keyboard("{End}{Backspace}");
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});
