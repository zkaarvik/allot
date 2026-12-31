/** Linking a bank and importing a bank file say at once that they wait while the plan follows YNAB. */
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import type { meQuery } from "../lib/queries";
import { account, button, showScreen } from "../test/screen";
import { FileImportDialog } from "./FileImportDialog";
import { LinkBankDialog } from "./LinkBankDialog";

type Me = Awaited<ReturnType<NonNullable<typeof meQuery.queryFn>>>;

const props = { planId: "p1", isOpen: true, onClose: () => {} };
const dialogs = [
  {
    name: "Link a bank",
    Dialog: () => <LinkBankDialog {...props} />,
    first: "Sign in to a bank",
    why: "Robin's plan follows YNAB, so its transactions come from there and not from a bank. Stop following YNAB first, under Settings, Import from YNAB.",
  },
  {
    name: "Import a bank file",
    Dialog: () => <FileImportDialog {...props} account={account("a1", "Chequing")} />,
    first: "Choose a file",
    why: "Robin's plan follows YNAB, so its transactions come from there and not from a file. Stop following YNAB first, under Settings, Import from YNAB.",
  },
];

const show = (Dialog: () => React.ReactNode, ynabUpdatedAt: number | null) =>
  showScreen(Dialog, {
    at: "/accounts",
    answers: {
      "GET /api/me": (): Me => ({
        user: { id: "u1", name: "Robin", email: "robin@example.com" },
        household: { name: "", bankCountry: "CA", timeZone: "America/Vancouver", importDailyLimit: true },
        plans: [
          { id: "p1", name: "Robin's plan", personName: "Robin", currency: "CAD", importing: false, ynabUpdatedAt },
        ],
        defaultPlanId: "p1",
      }),
      "GET /api/plans/p1/connections/providers": () => ({ providers: ["plaid"] }),
      "GET /api/plans/p1/import/file/a1": () => ({ mapping: null }),
    },
  });

for (const { name, Dialog, first, why } of dialogs) {
  test(`${name} says why it waits when it opens, instead of starting`, async () => {
    await show(Dialog, Date.now());
    await expect.element(page.getByRole("dialog").getByText(why)).toBeVisible();
    await expect.element(button(first)).not.toBeInTheDocument();
  });

  test(`${name} works for a plan that doesn't follow YNAB`, async () => {
    const { client } = await show(Dialog, null);
    await expect.element(button(first)).toBeVisible();
    // Still there once the plan is known not to follow.
    await expect.poll(() => client.getQueryState(["me"])?.status).toBe("success");
    await expect.element(button(first)).toBeVisible();
  });
}
