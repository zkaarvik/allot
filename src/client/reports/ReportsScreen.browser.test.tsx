/** What changed, on the whole Reports screen, over months of spending played by the test. */
import type { InferResponseType } from "hono/client";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { addMonths } from "../../domain/months";
import type { planApi } from "../lib/plan";
import type { ReportLookups, ReportSearch } from "../lib/reports";
import type { SpentRow } from "../lib/whatChanged";
import { showScreen, thisMonth } from "../test/screen";
import { ReportsScreen } from "./ReportsScreen";

beforeEach(() => page.viewport(1280, 900));

type ReportLines = InferResponseType<typeof planApi.reports.lines.$get, 200>;

const spent = (ago: number, categoryId: string, dollars: number): SpentRow => ({
  month: addMonths(thisMonth, -ago),
  categoryId,
  amount: dollars * 100,
  purchases: 1,
  settled: 0,
  saved: 0,
});

async function open(rows: SpentRow[]) {
  const firstDate = `${rows.map((r) => r.month).sort()[0]!}-01`;
  const lookups: ReportLookups = {
    accounts: [{ id: "a1", name: "Chequing", kind: "chequing", onBudget: true, closed: false }],
    categories: (["Groceries", "Dining out"] as const).map((name) => ({
      id: name,
      name,
      groupId: "everyday",
      role: "spending",
      deleted: false,
    })),
    groups: [{ id: "everyday", name: "Everyday" }],
    firstDate,
  };
  function Screen() {
    const [search, setSearch] = useState<ReportSearch>({ report: "changes", range: "this-month" });
    return (
      <ReportsScreen planId="p1" search={search} setSearch={(change) => setSearch((now) => ({ ...now, ...change }))} />
    );
  }
  await showScreen(Screen, {
    at: "/reports",
    answers: {
      "GET /api/plans/p1/reports/lookups": () => lookups,
      "GET /api/plans/p1/reports/same-days": ({ query }) => ({
        rows: rows.filter((r) => `${r.month}-01` >= query.get("from")! && `${r.month}-01` <= query.get("to")!),
      }),
      "GET /api/plans/p1/reports/lines": ({ query }) =>
        ({
          lines: rows
            .filter((r) => r.categoryId === query.get("categoryId") && `${r.month}-01` >= query.get("from")!)
            .filter((r) => `${r.month}-01` <= query.get("to")!)
            .map((r) => ({
              lineId: r.month,
              transactionId: r.month,
              date: `${r.month}-01`,
              amount: -r.amount,
              payee: "Costco",
              memo: null,
              accountId: "a1",
              account: "Chequing",
              transferAccount: null,
              categoryId: r.categoryId,
            })),
          more: false,
        }) satisfies ReportLines,
    },
  });
}

const report = () => page.getByRole("region", { name: "What changed", exact: true });
const choose = async (filter: RegExp, option: string) => {
  await userEvent.click(page.getByRole("group", { name: "Filters" }).getByRole("button", { name: filter }));
  await userEvent.click(page.getByRole("option", { name: option }));
};

test("a new plan is told that what's usual can't be known yet", async () => {
  await open([spent(0, "Groceries", 75)]);
  await expect.element(report()).toMatchTextContent("needs 3 full months before this one");
});

test("a month is compared with the ones before it, or with last year, and a row opens on its months", async () => {
  await open([
    spent(13, "Groceries", 70),
    ...[1, 2, 3, 4, 5, 6].flatMap((ago) => [spent(ago, "Groceries", 100), spent(ago, "Dining out", 60)]),
    spent(0, "Groceries", 180),
    spent(0, "Dining out", 20),
  ]);
  await expect.element(report()).toMatchTextContent("$40.00 more than usual");
  await expect.element(report()).toMatchTextContent("Mostly Groceries.");
  const rows = report().getByRole("list", { name: "Changes by category" });
  await expect
    .element(rows.getByRole("button").nth(0))
    .toMatchTextContent(/Groceries.*\$180\.00, usually \$100\.00.*\+\$80\.00/);
  await expect
    .element(rows.getByRole("button").nth(1))
    .toMatchTextContent(/Dining out.*\$20\.00, usually \$60\.00.*−\$40\.00/);
  await userEvent.click(rows.getByRole("button", { name: /^Groceries/ }));
  const history = rows.getByRole("list", { name: "Groceries by month" });
  await expect.poll(() => history.getByRole("listitem").elements().length).toBe(7);
  await expect.element(rows.getByText("1 purchase, as usual.")).toBeVisible();

  await choose(/Month$/, "Last month");
  await expect.element(report()).toMatchTextContent("The same as usual");
  await choose(/Compared with$/, "vs last year");
  await expect.element(report()).toMatchTextContent("$90.00 more than last year");
  await expect.element(rows.getByRole("button", { name: /^Groceries/ })).toMatchTextContent("$100.00, was $70.00");
  // The row that's still open lists last year's transactions too.
  const lists = rows.getByRole("region", { name: /^Spending in Groceries, / });
  await expect.poll(() => lists.elements().length).toBe(2);
  await expect.element(lists.last()).toMatchTextContent("$70.00");
});

test("a plan that began less than a year ago has no last year to compare with", async () => {
  await open([1, 2, 3, 4].map((ago) => spent(ago, "Groceries", 100)));
  await expect.element(report()).toMatchTextContent("less than usual");
  await choose(/Compared with$/, "vs last year");
  await expect.element(report()).toMatchTextContent("to compare with");
});
