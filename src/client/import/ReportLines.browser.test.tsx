/** The transactions behind a figure in the check against YNAB, with the API played by the test. */
import type { InferResponseType } from "hono/client";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import type { planApi } from "../lib/plan";
import { showScreen } from "../test/screen";
import { ReportLines } from "./ReportLines";

type Lines = InferResponseType<typeof planApi.import.ynab.report.transactions.$get, 200>;

test("on a phone, long names leave room for the amount", async () => {
  await page.viewport(360, 700);
  await showScreen(() => <ReportLines planId="p1" month="2026-11" categoryId="c1" />, {
    at: "/import/report",
    answers: {
      "GET /api/plans/p1/import/ynab/report/transactions": () =>
        ({
          lines: [
            {
              id: "l1",
              transactionId: "t1",
              accountId: "a1",
              date: "2026-11-05",
              account: "Joint everyday chequing account",
              payee: "The corner market and garden centre",
              memo: null,
              category: "Groceries and household supplies",
              amount: -1234567_89,
            },
          ],
          more: false,
        }) satisfies Lines,
    },
  });
  const amount = page.getByText(/1,234,567\.89/);
  await expect.element(amount).toBeVisible();
  expect(amount.element().getBoundingClientRect().right).toBeLessThanOrEqual(360);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
});
