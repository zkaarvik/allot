/** The whole Reports screen: What changed, over months of spending played by the test, and what a first visit asks for. */
import { onlineManager } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { addMonths } from "../../domain/months";
import { setConnection } from "../lib/connection";
import type { planApi } from "../lib/plan";
import type { ReportKind, ReportLookups, ReportSearch } from "../lib/reports";
import type { SpentRow } from "../lib/whatChanged";
import { button, press, showScreen, thisMonth } from "../test/screen";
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

const lists = (firstDate: string): ReportLookups => ({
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
});

async function open(rows: SpentRow[]) {
  const firstDate = `${rows.map((r) => r.month).sort()[0]!}-01`;
  const lookups = lists(firstDate);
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

/** Opens a report whose lists don't answer until they're let through. */
async function firstVisit(search: ReportSearch) {
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  const { asked } = await showScreen(() => <ReportsScreen planId="p1" search={search} setSearch={() => {}} />, {
    at: "/reports",
    answers: {
      // The plan began this month, so there's nothing earlier to compare with.
      "GET /api/plans/p1/reports/lookups": () => held.then(() => lists(`${thisMonth}-01`)),
      "GET /api/plans/p1/reports/spending": () => ({
        rows: [
          { month: thisMonth, categoryId: "Groceries", amount: 75_00 },
          { month: thisMonth, categoryId: "Dining out", amount: 20_00 },
        ],
      }),
      "GET /api/plans/p1/reports/income": () => ({ rows: [] }),
      "GET /api/plans/p1/reports/net-worth": () => ({ rows: [] }),
    },
  });
  const reports = () =>
    asked.filter((request) => request.includes("/reports/")).map((request) => request.split("/").at(-1)!);
  return { reports, answer };
}

test.each<[ReportKind, string[]]>([
  ["spending", ["spending"]],
  ["trend", ["spending"]],
  ["cashflow", ["income", "spending"]],
  ["net-worth", ["net-worth"]],
  ["income", ["income"]],
])("a first visit to %s asks for its figures along with the lists, and only once", async (report, figures) => {
  const { reports, answer } = await firstVisit({ report, range: "12-months", accounts: ["a1"] });
  await expect.poll(() => reports().sort()).toEqual([...figures, "lookups"].sort());
  answer();
  await expect.element(page.getByRole("group", { name: "Filters" })).toBeVisible();
  await expect.element(page.getByText("Adding it up…")).not.toBeInTheDocument();
  expect(reports().sort()).toEqual([...figures, "lookups"].sort());
});

test("all time's figures wait for the lists, which say when the plan began", async () => {
  const { reports, answer } = await firstVisit({ report: "spending", range: "all" });
  await expect.poll(reports).toEqual(["lookups"]);
  answer();
  await expect.poll(reports).toEqual(["lookups", "spending"]);
});

test("a filter on a category that no longer exists still opens on a first visit", async () => {
  const { reports, answer } = await firstVisit({ report: "spending", range: "12-months", categories: ["gone"] });
  await expect.poll(() => reports().sort()).toEqual(["lookups", "spending"]);
  answer();
  await expect.element(page.getByText("No spending in these dates.")).toBeVisible();
  await expect.element(page.getByRole("group", { name: "Filters" })).toBeVisible();
});

test("when the lists can't load, the title and the choice of report stay, and Try again asks only for what failed", async () => {
  const failing = new Set(["lookups", "income"]);
  const answer = (name: string, body: unknown) => () =>
    failing.has(name)
      ? Response.json({ error: { code: "internal_error", message: `No ${name}.` } }, { status: 500 })
      : body;
  const { asked } = await showScreen(
    () => <ReportsScreen planId="p1" search={{ report: "cashflow", range: "12-months" }} setSearch={() => {}} />,
    {
      at: "/reports",
      answers: {
        "GET /api/plans/p1/reports/lookups": answer("lookups", lists(`${thisMonth}-01`)),
        "GET /api/plans/p1/reports/spending": answer("spending", {
          rows: [{ month: thisMonth, categoryId: "Groceries", amount: 75_00 }],
        }),
        "GET /api/plans/p1/reports/income": answer("income", { rows: [] }),
      },
    },
  );
  await expect.element(page.getByText("No lookups.")).toBeVisible();
  await expect.element(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();
  await expect.element(page.getByRole("navigation", { name: "Reports" })).toBeVisible();
  failing.delete("lookups");
  await press(button("Try again"));

  await expect.element(page.getByText("No income.")).toBeVisible();
  failing.delete("income");
  await press(button("Try again"));
  await expect
    .element(page.getByRole("region", { name: "Income vs spending", exact: true }))
    .toMatchTextContent("$75.00 net");
  await expect.element(button("Try again")).not.toBeInTheDocument();
  expect(asked.filter((request) => request.endsWith("/reports/spending"))).toHaveLength(1);
});

test("offline, with nothing saved, it keeps its title and says it isn't saved", async () => {
  setConnection("offline");
  onlineManager.setOnline(false);
  try {
    await open([spent(0, "Groceries", 10)]);
    await expect.element(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();
    await expect.element(page.getByText("Not saved on this device.")).toBeVisible();
    // Back online, the report loads in its place.
    setConnection("online");
    onlineManager.setOnline(true);
    await expect.element(report()).toBeVisible();
    await expect.element(page.getByText("Not saved on this device.")).not.toBeInTheDocument();
  } finally {
    onlineManager.setOnline(true);
  }
});

test.each<[ReportKind, string, string]>([
  ["net-worth", "Net worth", "$500.00"],
  ["trend", "Over time", "$20.00"],
  // Its spending answers first, which isn't enough for a net.
  ["cashflow", "Income vs spending", "+$55.00 net"],
])("%s has no figures until they load, and offline says when they aren't saved", async (kind, name, total) => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  const lookups = lists(`${thisMonth}-01`);
  function Screen() {
    const [search, setSearch] = useState<ReportSearch>({ report: kind, range: "this-month" });
    return (
      <ReportsScreen planId="p1" search={search} setSearch={(change) => setSearch((now) => ({ ...now, ...change }))} />
    );
  }
  await showScreen(Screen, {
    at: "/reports",
    answers: {
      "GET /api/plans/p1/reports/lookups": () => lookups,
      "GET /api/plans/p1/reports/net-worth": () =>
        held.then(() => ({ rows: [{ month: thisMonth, accountId: "a1", balance: 500_00 }] })),
      "GET /api/plans/p1/reports/spending": async () => {
        if (kind === "trend") await held;
        return { rows: [{ month: thisMonth, categoryId: "Groceries", amount: 20_00 }] };
      },
      "GET /api/plans/p1/reports/income": () =>
        held.then(() => ({ rows: [{ month: thisMonth, payeeId: "work", payee: "Work", amount: 75_00 }] })),
    },
  });
  const shown = page.getByRole("region", { name, exact: true });
  const byMonth = page.getByRole("region", { name: `${name}: by month` });
  await expect.element(shown).toMatchTextContent(/^Adding it up…$/);
  await expect.element(byMonth).not.toBeInTheDocument();
  await expect.element(button("Export CSV")).not.toBeInTheDocument();
  answer();
  await expect.element(shown).toMatchTextContent(total);
  await expect.element(byMonth).toBeVisible();

  setConnection("offline");
  onlineManager.setOnline(false);
  try {
    // The figures for the dates before aren't an answer for these.
    await choose(/Dates$/, "Last 12 months");
    await expect.element(shown).toMatchTextContent(/^Not saved on this device\.$/);
    await expect.element(byMonth).not.toBeInTheDocument();
    await expect.element(button("Export CSV")).not.toBeInTheDocument();
  } finally {
    onlineManager.setOnline(true);
  }
});

test.each<[ReportKind, string, string]>([
  ["spending", "Spending", "$75.00 spent"],
  ["income", "Income", "$75.00 in"],
])("offline, %s for dates that aren't saved says so, without the last dates' figures", async (kind, name, total) => {
  function Screen() {
    const [search, setSearch] = useState<ReportSearch>({ report: kind, range: "this-month" });
    return (
      <ReportsScreen planId="p1" search={search} setSearch={(change) => setSearch((now) => ({ ...now, ...change }))} />
    );
  }
  await showScreen(Screen, {
    at: "/reports",
    answers: {
      "GET /api/plans/p1/reports/lookups": () => lists(`${thisMonth}-01`),
      "GET /api/plans/p1/reports/spending": () => ({
        rows: [{ month: thisMonth, categoryId: "Groceries", amount: 75_00 }],
      }),
      "GET /api/plans/p1/reports/income": () => ({
        rows: [{ month: thisMonth, payeeId: "work", payee: "Work", amount: 75_00 }],
      }),
    },
  });
  const shown = page.getByRole("region", { name, exact: true });
  await expect.element(shown).toMatchTextContent(total);
  setConnection("offline");
  onlineManager.setOnline(false);
  try {
    await choose(/Dates$/, "Last 12 months");
    await expect.element(shown).toMatchTextContent(/^Not saved on this device\.$/);
    // What's saved still shows.
    await choose(/Dates$/, "This month");
    await expect.element(shown).toMatchTextContent(total);
  } finally {
    onlineManager.setOnline(true);
  }
});

test("offline, a row's transactions that aren't saved say so, and load once back online", async () => {
  await open([...[1, 2, 3].map((ago) => spent(ago, "Groceries", 100)), spent(0, "Groceries", 180)]);
  const row = report().getByRole("button", { name: /^Groceries/ });
  await expect.element(row).toBeVisible();
  setConnection("offline");
  onlineManager.setOnline(false);
  try {
    await userEvent.click(row);
    const lines = report().getByRole("region", { name: "Spending in Groceries" });
    await expect.element(lines).toMatchTextContent(/^Not saved on this device\.$/);
    setConnection("online");
    onlineManager.setOnline(true);
    await expect.element(lines).toMatchTextContent("Costco");
  } finally {
    setConnection("online");
    onlineManager.setOnline(true);
  }
});

test("on a tablet held upright, the screen's name stays on one line beside the reports", async () => {
  // What a 768 px screen leaves beside the sidebar, which isn't shown here.
  await page.viewport(660, 1024);
  await open([spent(0, "Groceries", 75)]);
  const name = page.getByRole("heading", { name: "Reports", level: 1 });
  await expect.element(name).toBeVisible();
  const text = document.createRange();
  text.selectNodeContents(name.element());
  // One box for each line the word is on.
  expect(text.getClientRects()).toHaveLength(1);
});
