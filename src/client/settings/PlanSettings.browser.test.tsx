/** A setting's row: it opens in place, saves on its own, and asks before changes are left behind. */
import { Link } from "@tanstack/react-router";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { button, showScreen } from "../test/screen";
import { PlanSettings } from "./PlanSettings";

function Screen() {
  return (
    <>
      <Link to="/plans/$planId/activity" params={{ planId: "p1" }}>
        Activity
      </Link>
      <PlanSettings planId="p1" />
    </>
  );
}

test("a setting opens in place, and asks before leaving changes behind", async () => {
  let saved = { name: "Home", personName: "Robin", currency: "CAD", currencyLocked: true };
  const { address } = await showScreen(Screen, {
    at: "/settings/plan",
    answers: {
      "GET /api/plans/p1/settings": () => saved,
      "PUT /api/plans/p1/settings": ({ body }) => (saved = { ...saved, ...(body as object) }),
    },
  });
  await userEvent.click(button("Plan name, Home"));
  const name = page.getByRole("textbox", { name: "Plan name" });
  await expect.element(name).toHaveFocus();
  await userEvent.fill(name, "Home B");
  await userEvent.click(page.getByRole("link", { name: "Activity" }));
  const ask = page.getByRole("dialog", { name: "Leave without saving?" });
  await userEvent.click(ask.getByRole("button", { name: "Keep editing" }));
  await expect.element(name).toHaveValue("Home B");
  expect(address()).toBe("/plans/p1/settings/plan");

  // Saving without a name asks for one, until there is one.
  await userEvent.fill(name, "");
  await userEvent.click(button("Save"));
  await expect.element(page.getByRole("alert")).toBeVisible();
  await userEvent.fill(name, "Home B");
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();

  await userEvent.click(button("Save"));
  await expect.element(button("Plan name, Home B")).toHaveFocus();
  expect(saved).toMatchObject({ name: "Home B", personName: "Robin" });

  // Escape closes a row without saving.
  await userEvent.click(button("Whose money it tracks, Robin"));
  await userEvent.keyboard("Sam{Escape}");
  await expect.element(button("Whose money it tracks, Robin")).toHaveFocus();
  expect(saved.personName).toBe("Robin");

  await userEvent.click(page.getByRole("link", { name: "Activity" }));
  await expect.poll(address).toBe("/plans/p1/activity");
  await expect.element(ask).not.toBeInTheDocument();
});
