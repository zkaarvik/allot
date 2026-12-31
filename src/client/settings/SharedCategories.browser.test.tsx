/** Setting up shared categories: made and matched from the plan's own, renamed, and removed. */
import type { InferResponseType } from "hono/client";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { planApi } from "../lib/plan";
import type { Sharing } from "../lib/sharing";
import { button, showScreen } from "../test/screen";
import { SharedCategories } from "./SharedCategories";

const spending = (id: string, name: string) => ({
  id,
  groupId: "g1",
  name,
  role: "spending" as const,
  hidden: false,
  monthlyTarget: null,
});
const plansOwn = {
  groups: [
    {
      id: "g1",
      name: "Everyday",
      system: null,
      hidden: false,
      categories: [spending("c1", "🛒 Groceries"), spending("c2", "Rent"), spending("c3", "Clothing")],
    },
  ],
} satisfies InferResponseType<typeof planApi.categories.$get, 200>;

test("shared categories are matched as they're made from the plan, and can be renamed and removed", async () => {
  let shared: Sharing["sharedCategories"] = [];
  let mappings: Sharing["mappings"] = [];
  let inUse = true;
  await showScreen(() => <SharedCategories planId="p1" />, {
    at: "/settings/shared-expenses",
    answers: {
      "GET /api/sharing": () =>
        ({ pairs: [], sharedCategories: shared, mappings, settlementAccounts: {} }) satisfies Sharing,
      "GET /api/plans/p1/categories": () => plansOwn,
      "POST /api/sharing/categories": ({ body }) => {
        const made = (body as { names: string[] }).names.map((name) => ({
          id: `s-${name}`,
          householdId: "h1",
          name,
          archived: false,
          createdAt: 1,
          updatedAt: 1,
        }));
        shared = [...shared, ...made];
        return { sharedCategories: made };
      },
      "PUT /api/sharing/plans/p1/mappings": ({ body }) => {
        const { import: counts } = body as { import: { categoryId: string; sharedCategoryId: string }[] };
        mappings = counts.map((m) => ({ planId: "p1", kind: "import", ...m }));
        return { changed: counts.length };
      },
      "PATCH /api/sharing/categories/:id": ({ params, body }) => {
        const change = body as { name?: string; archived?: boolean };
        if (change.archived && inUse)
          return Response.json({ error: { code: "shared_category_in_use", message: "Not settled." } }, { status: 409 });
        shared = shared.map((c) => (c.id === decodeURIComponent(params["id"]!) ? { ...c, ...change } : c));
        return { sharedCategory: shared[0] };
      },
    },
  });
  await userEvent.click(button("Start from this plan's categories"));
  await expect.element(button("Change Groceries")).toMatchTextContent("Same in this plan");
  await expect.element(button("Change Rent")).toMatchTextContent("Same in this plan");
  await expect.element(button("Match by name")).not.toBeInTheDocument();

  await userEvent.click(button("Change Rent"));
  const name = page.getByRole("textbox", { name: "Shared category" });
  await expect.element(name).toHaveFocus();
  await userEvent.fill(name, "Home");
  await userEvent.click(button("Save"));
  await expect.element(button("Change Home")).toMatchTextContent("Rent");

  // Refused in the dialog, which stays open to try again.
  await userEvent.click(button("Change Home"));
  await userEvent.click(button("Remove"));
  const ask = page.getByRole("dialog", { name: "Remove Home?" });
  // Escape closes only the question.
  await userEvent.keyboard("{Escape}");
  await expect.element(ask).not.toBeInTheDocument();
  await expect.element(name).toHaveValue("Home");
  await userEvent.click(button("Remove"));
  await userEvent.click(ask.getByRole("button", { name: "Remove" }));
  await expect.element(ask.getByText("Not settled.")).toBeVisible();
  inUse = false;
  await userEvent.click(ask.getByRole("button", { name: "Remove" }));
  await expect.element(ask).not.toBeInTheDocument();
  await expect.element(button("Change Home")).not.toBeInTheDocument();
  await expect.element(button("Change Groceries")).toBeVisible();
});
