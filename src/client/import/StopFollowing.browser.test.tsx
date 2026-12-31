/** The end of following YNAB, with the API played by the test. */
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { showScreen } from "../test/screen";
import { StopFollowing } from "./StopFollowing";

test("while an older file waits for an answer, it points to the choice above, not to the access token", async () => {
  const notCompared = () => Response.json({ error: { code: "x", message: "Not compared" } }, { status: 404 });
  await showScreen(
    () => (
      <StopFollowing
        planId="p1"
        followed={{ ynabPlanId: "y1", ynabPlanName: "Home", updatedAt: Date.now() }}
        leaving
        update="older"
        onLeave={() => {}}
        onStay={() => {}}
      />
    ),
    {
      at: "/import",
      answers: {
        "GET /api/plans/p1/import/ynab/report": notCompared,
        "GET /api/plans/p1/import/ynab/report/figures": notCompared,
      },
    },
  );
  await expect.element(page.getByText(/Choose above whether to update from the older file, or stop now/)).toBeVisible();
  await expect.element(page.getByText(/access token/)).not.toBeInTheDocument();
});
