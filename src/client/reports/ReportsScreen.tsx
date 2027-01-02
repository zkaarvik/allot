/**
 * Reports (route /plans/$planId/reports, product plan §5.7): spending by category, what changed from
 * usual, spending over time, income vs spending, net worth and income by payee. One row of filters (date range,
 * accounts, categories, my share only) above the report; on a phone they're a grid that starts with which report. The ones by month have a chart with its table under it; spending and income are one
 * ranked list whose rows open their transactions. Each exports as CSV.
 * The filters are in the address, so a report can be shared as a link.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { addDays, dayLabel } from "../../domain/dates";
import { cents, type CurrencyCode, formatMoney, minorUnits } from "../../domain/money";
import { addMonths, type Month, monthLabel, monthOf, monthRange } from "../../domain/months";
import { NEEDS_CATEGORY } from "../../domain/registerSearch";
import { useWide } from "../accounts/rows";
import { useReadOnly } from "../lib/connection";
import { useOld } from "../lib/oldFigures";
import { usePageTitle } from "../lib/pageTitle";
import { useCurrency } from "../lib/planSettings";
import {
  downloadCsv,
  earlierDates,
  endsMonth,
  fromFirstUsed,
  fullMonths,
  incomeQuery,
  linesQuery,
  loadFigures,
  lookupsQuery,
  monthDates,
  netWorthChanges,
  netWorthFrom,
  netWorthQuery,
  periodLabel,
  RANGE_LABELS,
  type RangePreset,
  reportDates,
  type ReportKind,
  type ReportLookups,
  type ReportSearch,
  type ReportTable,
  sameDaysQuery,
  spendingQuery,
  toCsv,
  toQuery,
} from "../lib/reports";
import { usePlanPair } from "../lib/sharing";
import { useToday } from "../lib/thisMonth";
import {
  type Change,
  changeText,
  comparedMonths,
  type Comparison,
  COMPARISON_LABELS,
  FEWEST_MONTHS,
  mainCauses,
  savedText,
  whatChanged,
} from "../lib/whatChanged";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { ChoiceSelect } from "../ui/ChoiceSelect";
import { cx } from "../ui/cx";
import { Dims } from "../ui/Dims";
import { MultiPicker } from "../ui/MultiPicker";
import { LoadingPanel } from "../ui/LoadingPanel";
import { NotSaved } from "../ui/NotSaved";
import { Panel } from "../ui/Panel";
import { headingClass, titleRowClass } from "../ui/StickyHeader";
import { Problem } from "../ui/Problem";
import { ChangeList, MonthHistory } from "./ChangeList";
import {
  ASSETS_SCALE,
  DEBTS_SCALE,
  INCOME,
  IncomeSpending,
  Legend,
  NetWorth,
  OTHER,
  SERIES,
  type Series,
  SeriesLegend,
  SINGLE,
  SPENDING,
  StackedByMonth,
} from "./charts";
import { RangeDate } from "./RangeDate";
import { RankedList, shareOf } from "./RankedList";

const REPORTS: { id: ReportKind; name: string }[] = [
  { id: "spending", name: "Spending" },
  { id: "changes", name: "What changed" },
  { id: "trend", name: "Over time" },
  { id: "income", name: "Income" },
  { id: "cashflow", name: "Income vs spending" },
  { id: "net-worth", name: "Net worth" },
];

/** Reports with a row per month, which show their table under the chart. */
const BY_MONTH = new Set<ReportKind>(["trend", "cashflow", "net-worth"]);

/** Which filters mean something for each report. */
const USES = {
  accounts: new Set<ReportKind>(["spending", "changes", "trend", "cashflow", "net-worth", "income"]),
  categories: new Set<ReportKind>(["spending", "changes", "trend"]),
  mine: new Set<ReportKind>(["spending", "changes", "trend", "cashflow"]),
  by: new Set<ReportKind>(["spending", "trend"]),
};

interface Context {
  planId: string;
  search: ReportSearch;
  setSearch: (change: Partial<ReportSearch>) => void;
  lookups: ReportLookups;
  query: { from: string; to: string; accounts?: string | undefined };
  /** The same days earlier, to compare with; null when the plan doesn't go back that far. */
  earlier: { from: string; to: string; accounts?: string | undefined } | null;
  months: string[];
  currency: CurrencyCode;
  /** Short month labels for an axis: "Dec", with the year when the range spans more than one. */
  axisMonth: (month: string) => string;
  onTable: (table: ReportTable) => void;
  /** Export CSV, for the report's heading. None on a phone, or with nothing to export. */
  exporter: ReactNode;
}

const upToToday = ({ from, to }: { from: string; to: string }, today: string) => ({
  from,
  to: to > today ? today : to,
});

export function ReportsScreen({
  planId,
  search,
  setSearch,
}: {
  planId: string;
  search: ReportSearch;
  setSearch: (change: Partial<ReportSearch>) => void;
}) {
  const wide = useWide();
  const lookups = useQuery(lookupsQuery(planId));
  const today = useToday();
  const queryClient = useQueryClient();
  // Not while saved data is being put back, which may have the lists.
  const firstVisit = lookups.isLoading;
  // The report asks for its own figures once it's shown, which is after the lists: it needs their names.
  useEffect(() => {
    if (firstVisit) loadFigures(queryClient, planId, search, today);
  }, [firstVisit, planId, search, today, queryClient]);
  const currency = useCurrency();
  const [table, setTable] = useState<ReportTable | null>(null);
  const sharing = usePlanPair(planId) !== null;
  const title = REPORTS.find((r) => r.id === search.report)!.name;
  usePageTitle(`Reports: ${title}`);

  // A phone's header already says Reports, and its filters have the choice of report.
  const header = (
    <div className={cx(titleRowClass, "gap-3 max-sm:sr-only")}>
      <h1 className={cx(headingClass, "flex-none")}>Reports</h1>
      <nav aria-label="Reports" className="ml-auto hidden flex-wrap gap-1 rounded-nav bg-track p-1 sm:flex">
        {REPORTS.map((r) => (
          <button
            key={r.id}
            type="button"
            aria-current={search.report === r.id ? "page" : undefined}
            onClick={() => setSearch({ report: r.id })}
            className={cx(
              "cursor-default rounded-tab px-3 py-[6px] text-small font-semibold whitespace-nowrap outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
              search.report === r.id ? "bg-raised" : "hover:bg-raised/60",
            )}
          >
            {r.name}
          </button>
        ))}
      </nav>
    </div>
  );
  if (lookups.isPending)
    return (
      <main className="flex flex-col gap-[18px] sm:gap-3">
        {header}
        <LoadingPanel className="h-[420px]" />
      </main>
    );
  if (lookups.isError)
    return (
      <main className="flex flex-col gap-[18px] sm:gap-3">
        {header}
        <Panel>
          <Failed message={lookups.error.message} onRetry={() => void lookups.refetch()} />
        </Panel>
      </main>
    );
  const asked = reportDates(search, today, lookups.data.firstDate);
  // What changed is about one month: the last of the dates another report was left on.
  const dates = search.report === "changes" ? upToToday(monthDates(monthOf(asked.to)), today) : asked;
  const months = monthRange(monthOf(dates.from), monthOf(dates.to));
  const earlier = earlierDates(search.range, dates, lookups.data.firstDate);
  const manyYears = months.length > 0 && months[0]!.slice(0, 4) !== months[months.length - 1]!.slice(0, 4);
  const short = new Intl.DateTimeFormat("en-CA", { month: "short", timeZone: "UTC" });
  const axisMonth = (m: string) => {
    const name = short.format(new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1))).replace(".", "");
    return manyYears ? `${name} ’${m.slice(2, 4)}` : name;
  };
  const ctx: Context = {
    planId,
    search,
    setSearch,
    lookups: lookups.data,
    query: toQuery(dates, USES.accounts.has(search.report) ? search.accounts : undefined),
    earlier: earlier && toQuery(earlier, search.accounts),
    months,
    currency,
    axisMonth,
    onTable: setTable,
    exporter: wide && table && table.rows.length > 0 && (
      <Button
        size="small"
        onPress={() =>
          downloadCsv(
            `${title.toLowerCase().replace(/\s+/g, "-")}-${dates.from}-to-${dates.to}.csv`,
            toCsv(table.full ?? table, minorUnits(currency)),
          )
        }
      >
        Export CSV
      </Button>
    ),
  };

  return (
    <main className="flex flex-col gap-[18px] sm:gap-3">
      {header}
      <Filters ctx={ctx} dates={dates} sharing={sharing} wide={wide} />

      <Panel aria-label={title} className="flex flex-col gap-4">
        {search.report === "spending" && <SpendingReport ctx={ctx} />}
        {search.report === "changes" && <ChangesReport ctx={ctx} />}
        {search.report === "trend" && <TrendReport ctx={ctx} />}
        {search.report === "cashflow" && <CashflowReport ctx={ctx} />}
        {search.report === "net-worth" && <NetWorthReport ctx={ctx} />}
        {search.report === "income" && <IncomeReport ctx={ctx} />}
      </Panel>

      {table && table.rows.length > 0 && BY_MONTH.has(search.report) && (
        <Panel aria-label={`${title}: by month`} className="overflow-x-auto">
          <h2 className="mb-2 text-subtitle font-bold">By month</h2>
          <DataTable table={table} currency={currency} />
        </Panel>
      )}
    </main>
  );
}

/** A change's colour: up as money in, down as a balance below zero. Its sign says the same. */
const changeColour = (amount: number) => (amount > 0 ? "text-inflow" : "text-negative");

/** An amount's look: quiet at zero, so the months with something in them stand out. */
const amountLook = (amount: number, signed: boolean, strong: boolean) =>
  cx(amount === 0 ? "text-slate" : signed && changeColour(amount), strong && amount !== 0 && "font-semibold");

function DataTable({ table, currency }: { table: ReportTable; currency: CurrencyCode }) {
  return (
    <table className="w-full text-small">
      <thead className="text-slate">
        <tr>
          {table.columns.map((c, i) => (
            <th
              key={c}
              className={cx(
                "py-1.5 pr-3 whitespace-nowrap",
                table.strong === i ? "font-semibold" : "font-normal",
                table.rows.some((row) => typeof row[i] === "number") ? "text-right" : "text-left",
              )}
            >
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row, r) => (
          <tr key={r} className="border-t border-rule">
            {row.map((cell, i) => (
              <td
                key={i}
                className={cx(
                  "py-1.5 pr-3",
                  typeof cell === "number" ? "tabular text-right whitespace-nowrap" : "text-left whitespace-nowrap",
                  typeof cell === "number" && amountLook(cell, table.signed?.includes(i) ?? false, table.strong === i),
                )}
              >
                {typeof cell === "number"
                  ? formatMoney(cents(cell), currency, table.signed?.includes(i) ? { sign: "always" } : {})
                  : cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Filters({
  ctx,
  dates,
  sharing,
  wide,
}: {
  ctx: Context;
  dates: { from: string; to: string };
  sharing: boolean;
  wide: boolean;
}) {
  const { search, setSearch, lookups } = ctx;
  const accountOptions = lookups.accounts.map((a) => ({
    id: a.id,
    name: a.name,
    note: a.closed ? "closed" : a.onBudget ? undefined : "tracking",
  }));
  const groupName = new Map(lookups.groups.map((g) => [g.id, g.name]));
  const categoryOptions = lookups.categories
    .filter((c) => c.role === "spending" && !c.deleted)
    .sort(
      (a, b) =>
        lookups.groups.findIndex((g) => g.id === a.groupId) - lookups.groups.findIndex((g) => g.id === b.groupId),
    )
    .map((c) => ({ id: c.id, name: c.name, note: groupName.get(c.groupId) }));
  return (
    <div
      role="group"
      aria-label="Filters"
      className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap sm:items-center"
    >
      {!wide && (
        <ChoiceSelect
          slim
          label="Report"
          value={search.report}
          onChange={(id) => setSearch({ report: id as ReportKind })}
          options={REPORTS}
          className="col-span-2"
        />
      )}
      {search.report === "changes" ? (
        <>
          <MonthSelect ctx={ctx} month={monthOf(dates.from)} />
          <ChoiceSelect
            slim
            className="min-w-0"
            label="Compared with"
            value={search.usual ?? "6-months"}
            onChange={(id) => setSearch({ usual: id === "12-months" || id === "last-year" ? id : undefined })}
            options={Object.entries(COMPARISON_LABELS).map(([id, name]) => ({ id, name }))}
          />
        </>
      ) : (
        <ChoiceSelect
          // A phone has From and To side by side under it.
          className={cx("min-w-0", search.range === "custom" && "max-sm:col-span-2")}
          label="Dates"
          value={search.range}
          onChange={(id) =>
            setSearch(
              id === "custom"
                ? { range: "custom", from: dates.from, to: dates.to }
                : { range: id as RangePreset, from: undefined, to: undefined },
            )
          }
          options={Object.entries(RANGE_LABELS).map(([id, name]) => ({ id, name }))}
          slim
        />
      )}
      {search.range === "custom" && search.report !== "changes" && (
        <>
          <RangeDate label="From" value={dates.from} onChange={(from) => setSearch({ from })} />
          <RangeDate label="To" value={dates.to} onChange={(to) => setSearch({ to })} />
        </>
      )}
      {USES.accounts.has(search.report) && (
        <MultiPicker
          slim
          label="Accounts"
          all="All accounts"
          options={accountOptions}
          value={search.accounts ?? []}
          onChange={(accounts) => setSearch({ accounts })}
        />
      )}
      {USES.categories.has(search.report) && (
        <MultiPicker
          slim
          label="Categories"
          all="All categories"
          options={[{ id: NEEDS_CATEGORY, name: "Needs a category" }, ...categoryOptions]}
          value={search.categories ?? []}
          onChange={(categories) => setSearch({ categories })}
        />
      )}
      {USES.by.has(search.report) && (
        <ChoiceSelect
          className="min-w-0"
          label="Show"
          value={search.by ?? "category"}
          onChange={(by) => setSearch({ by: by === "group" ? "group" : undefined })}
          options={[
            { id: "category", name: "By category" },
            { id: "group", name: "By group" },
          ]}
          slim
        />
      )}
      {sharing && USES.mine.has(search.report) && (
        <Checkbox
          className="max-sm:col-span-2 sm:ml-1.5 sm:text-small sm:leading-6"
          isSelected={search.mine ?? false}
          onChange={(mine) => setSearch({ mine: mine || undefined })}
        >
          My share only
        </Checkbox>
      )}
    </div>
  );
}

/** How far back What changed goes. Older months are a custom range in another report away. */
const MONTHS_OFFERED = 24;

/** The one month What changed is about. It's kept as the range other reports use, so they open on the same month. */
function MonthSelect({ ctx, month }: { ctx: Context; month: Month }) {
  const thisMonth = monthOf(useToday());
  const lastMonth = addMonths(thisMonth, -1);
  const { firstDate } = ctx.lookups;
  const earliest = addMonths(thisMonth, 1 - MONTHS_OFFERED);
  const offered = monthRange(
    firstDate && monthOf(firstDate) > earliest ? monthOf(firstDate) : earliest,
    thisMonth,
  ).reverse();
  return (
    <ChoiceSelect
      slim
      className="min-w-0"
      label="Month"
      value={month}
      onChange={(id) =>
        ctx.setSearch(
          id === thisMonth
            ? { range: "this-month", from: undefined, to: undefined }
            : id === lastMonth
              ? { range: "last-month", from: undefined, to: undefined }
              : { range: "custom", ...monthDates(id) },
        )
      }
      options={(offered.includes(month) ? offered : [...offered, month]).map((id) => ({
        id,
        name: id === thisMonth ? "This month" : id === lastMonth ? "Last month" : monthLabel(id),
      }))}
    />
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="py-10 text-center text-slate">{children}</p>;
}

/** What's shown in place of something that couldn't load. */
function Failed({
  message,
  onRetry,
  size = "medium",
}: {
  message: string;
  onRetry: () => void;
  size?: "small" | "medium";
}) {
  return (
    <div>
      <Problem message={message} />
      <Button size={size} className="mt-3" onPress={onRetry}>
        Try again
      </Button>
    </div>
  );
}

/** Stands in for a report's figures until they load. Without a connection they never do. */
function NoFigures() {
  return <Empty>{useReadOnly() ? "Not saved on this device." : "Adding it up…"}</Empty>;
}

/**
 * Whether a report has no figures of its own to show. The last dates' or accounts' figures dim while its own load.
 * Without a connection its own never come, so the last ones would pass for them.
 */
function useMissing(figures: { isPending: boolean; isPlaceholderData: boolean }) {
  const readOnly = useReadOnly();
  return figures.isPending || (figures.isPlaceholderData && readOnly);
}

/** A category's name, or the plan's name for the row of spending that has none yet. */
const categoryName = (names: ReturnType<typeof nameMaps>, id: string) =>
  id === NEEDS_CATEGORY ? "Needs a category" : (names.category.get(id)?.name ?? "A deleted category");

const nameMaps = (lookups: ReportLookups) => ({
  category: new Map(lookups.categories.map((c) => [c.id, c])),
  group: new Map(lookups.groups.map((g) => [g.id, g.name])),
});

/** Spending rows, filtered to the chosen categories, keyed by category or group. What needs a category is a row of its own in both. */
function useSpending(ctx: Context) {
  const { search } = ctx;
  const mine = search.mine ? { mine: "true" as const } : {};
  const options = spendingQuery(ctx.planId, { ...ctx.query, ...mine });
  const spending = useQuery(options);
  const old = useOld(options.queryKey, spending);
  const names = nameMaps(ctx.lookups);
  const chosen = new Set(search.categories ?? []);
  const rows = (spending.data?.rows ?? []).filter((r) => chosen.size === 0 || chosen.has(r.categoryId));
  const keyOf = (categoryId: string) =>
    search.by === "group" && categoryId !== NEEDS_CATEGORY
      ? (names.category.get(categoryId)?.groupId ?? "no-group")
      : categoryId;
  const nameOf = (key: string) =>
    search.by === "group" && key !== NEEDS_CATEGORY ? (names.group.get(key) ?? "No group") : categoryName(names, key);
  return { spending, old, rows, keyOf, nameOf, names, mine, chosen };
}

function SpendingReport({ ctx }: { ctx: Context }) {
  const { spending, old, rows, keyOf, nameOf, names, mine, chosen } = useSpending(ctx);
  const earlier = useQuery({
    ...spendingQuery(ctx.planId, { ...(ctx.earlier ?? ctx.query), ...mine }),
    enabled: ctx.earlier !== null,
  });
  const missing = useMissing(spending);
  const [open, setOpen] = useState<string | null>(null);
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(keyOf(r.categoryId), (totals.get(keyOf(r.categoryId)) ?? 0) + r.amount);
  const list = [...totals.entries()].filter(([, v]) => v !== 0).sort((a, b) => b[1] - a[1]);
  const total = list.reduce((t, [, v]) => t + v, 0);
  const byGroup = ctx.search.by === "group";

  const table: ReportTable = {
    columns: byGroup ? ["Group", "Spent", "Share"] : ["Category", "Group", "Spent", "Share"],
    rows: list.map(([key, v]) => [
      nameOf(key),
      ...(byGroup ? [] : [names.group.get(names.category.get(key)?.groupId ?? "") ?? ""]),
      v,
      shareOf(v, total),
    ]),
  };
  useReportTable(ctx, table);

  if (spending.isError) return <Failed message={spending.error.message} onRetry={() => void spending.refetch()} />;
  if (missing) return <NoFigures />;
  // Nothing at all in the earlier dates is a plan that wasn't in use yet, not a month that cost nothing.
  const before = earlier.data?.rows ?? [];
  const waiting = spending.isPlaceholderData || earlier.isPending || earlier.isPlaceholderData;
  const compare =
    ctx.earlier === null || earlier.isError ? undefined : waiting ? (
      COMPARING
    ) : before.length === 0 ? undefined : (
      <Comparison
        ctx={ctx}
        now={total}
        before={before.filter((r) => chosen.size === 0 || chosen.has(r.categoryId)).reduce((t, r) => t + r.amount, 0)}
      />
    );
  return (
    <Dims old={old}>
      <Heading
        action={ctx.exporter}
        title={`${formatMoney(cents(total), ctx.currency)} spent`}
        compare={compare}
        note={ctx.search.mine ? "Your share only." : undefined}
      />
      {list.length === 0 ? (
        <Empty>No spending in these dates.</Empty>
      ) : (
        <RankedList
          rows={list.map(([key, v]) => ({
            id: key,
            name: nameOf(key),
            note: byGroup ? undefined : names.group.get(names.category.get(key)?.groupId ?? ""),
            amount: v,
          }))}
          currency={ctx.currency}
          label={byGroup ? "Spending by group" : "Spending by category"}
          open={open}
          onPress={(key) =>
            byGroup
              ? ctx.setSearch({
                  by: undefined,
                  categories:
                    key === NEEDS_CATEGORY
                      ? [NEEDS_CATEGORY]
                      : ctx.lookups.categories.filter((c) => c.groupId === key).map((c) => c.id),
                })
              : setOpen(open === key ? null : key)
          }
          details={
            byGroup
              ? undefined
              : (row) => <Lines ctx={ctx} filter={{ categoryId: row.id }} title={`Spending in ${row.name}`} />
          }
        />
      )}
    </Dims>
  );
}

/** A month's spending against its usual, the median of the months before, or against the same month last year. Each goes up to the same day. */
function ChangesReport({ ctx }: { ctx: Context }) {
  const today = useToday();
  const { search, lookups, currency } = ctx;
  const { from, to } = ctx.query;
  const month = monthOf(from);
  const comparison: Comparison = search.usual ?? "6-months";
  const lastYear = comparison === "last-year";
  const { compared, shown } = comparedMonths(comparison, month, lookups.firstDate);
  const enough = compared.length > 0;
  const options = sameDaysQuery(ctx.planId, {
    ...ctx.query,
    from: `${shown[0] ?? month}-01`,
    ...(search.mine ? { mine: "true" as const } : {}),
  });
  const spent = useQuery({ ...options, enabled: enough });
  const old = useOld(options.queryKey, spent);
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const names = nameMaps(lookups);
  const nameOf = (id: string) => categoryName(names, id);
  const chosen = new Set(search.categories ?? []);
  // Another month's figures, shown while this one's load, would all read as nothing spent.
  const rows = spent.isPlaceholderData ? [] : (spent.data?.rows ?? []);
  const changes = whatChanged(
    rows.filter((r) => chosen.size === 0 || chosen.has(r.categoryId)),
    { compared, shown },
    month,
  );
  const { standOut, smaller, irregular, saved, total, settled } = changes;
  const [openSaved, setOpenSaved] = useState<string | null>(null);
  const listed = all ? [...standOut, ...smaller] : standOut;
  const table: ReportTable = {
    columns: ["Category", "Group", "Kind", "Amount", lastYear ? monthLabel(addMonths(month, -12)) : "Usual", "Change"],
    rows: [
      ...[...standOut, ...smaller, ...irregular].map((c) => ({ ...c, kind: "Spending" })),
      ...saved.map((c) => ({ ...c, kind: "Savings" })),
    ].map((c) => [
      nameOf(c.categoryId),
      names.group.get(names.category.get(c.categoryId)?.groupId ?? "") ?? "",
      c.kind,
      c.now,
      c.usual,
      c.change,
    ]),
  };
  useReportTable(ctx, table);

  if (!enough && lastYear)
    return (
      <Empty>
        The plan doesn&rsquo;t have all of {monthLabel(addMonths(month, -12))} to compare with. Choose a later month, or
        compare with the last 6 months.
      </Empty>
    );
  if (!enough)
    return (
      <Empty>
        What&rsquo;s usual needs {FEWEST_MONTHS} full months before this one. Choose a later month, or come back when
        there are more.
      </Empty>
    );
  if (spent.isError) return <Failed message={spent.error.message} onRetry={() => void spent.refetch()} />;
  if (spent.isPending || spent.isPlaceholderData) return <NoFigures />;

  const money = (amount: number) => formatMoney(cents(amount), currency);
  const press = (id: string) => setOpen(open === id ? null : id);
  const settledText = (amount: number) =>
    `Settling up ${amount < 0 ? "took" : "added"} ${money(Math.abs(amount))} ${amount < 0 ? "off" : "to"}`;
  const whole = endsMonth(to);
  const yearAgo = addMonths(month, -12);
  /** The months whose transactions an open row lists: last year's too, when that's what it's compared with. */
  const listedMonths = [
    { month, dates: { from, to } },
    ...(lastYear
      ? [
          {
            month: yearAgo,
            dates: {
              from: `${yearAgo}-01`,
              to: whole ? addDays(`${addMonths(yearAgo, 1)}-01`, -1) : `${yearAgo}-${to.slice(8)}`,
            },
          },
        ]
      : []),
  ];
  const hasLines = (m: Month, categoryId: string, savings: boolean) =>
    rows.some(
      (r) =>
        r.month === m &&
        r.categoryId === categoryId &&
        (savings ? r.saved !== 0 : r.amount !== 0 || r.purchases > 0 || r.settled !== 0),
    );
  const details = (c: Change, savings = false) => (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
        <div className={cx("w-full", comparison === "6-months" ? "sm:w-[24rem]" : "sm:w-[40rem]")}>
          <MonthHistory
            change={c}
            months={[...shown, month]}
            currency={currency}
            label={`${nameOf(c.categoryId)} by month`}
            lineName={lastYear ? "Last year" : "Usually"}
            neutral={savings}
          />
        </div>
        <div>
          {!savings && <p>{changeText(c, comparison, money)}</p>}
          {c.settled !== 0 && <p className="text-slate">{settledText(c.settled)} this.</p>}
        </div>
      </div>
      {listedMonths
        .filter((l) => hasLines(l.month, c.categoryId, savings))
        .map((l) => (
          <Lines
            key={l.month}
            ctx={ctx}
            filter={{ categoryId: c.categoryId, only: savings ? "savings" : "spending" }}
            dates={l.dates}
            heading={lastYear ? periodLabel(l.dates, today) : undefined}
            title={`${savings ? "Savings" : "Spending"} in ${nameOf(c.categoryId)}${lastYear ? `, ${monthLabel(l.month)}` : ""}`}
          />
        ))}
    </div>
  );
  const causes = mainCauses(changes).map((c) =>
    c.categoryId === NEEDS_CATEGORY ? "spending that needs a category" : nameOf(c.categoryId),
  );
  const against = lastYear
    ? (whole ? "" : "the same days in ") + monthLabel(addMonths(month, -12))
    : `${whole ? "" : "the same days in "}the ${compared.length} months before`;
  const than = lastYear ? "last year" : "usual";
  return (
    <Dims old={old}>
      <Heading
        action={ctx.exporter}
        title={
          total === 0 ? `The same as ${than}` : `${money(Math.abs(total))} ${total > 0 ? "more" : "less"} than ${than}`
        }
        compare={causes.length > 0 && `Mostly ${causes.join(" and ")}.`}
        note={`${periodLabel({ from, to }, today)}, against ${against}${search.mine ? ", your share only" : ""}.${settled === 0 ? "" : ` ${settledText(settled)} this month’s spending.`}`}
      />
      {listed.length > 0 ? (
        <ChangeList
          changes={listed}
          nameOf={nameOf}
          currency={currency}
          lastYear={lastYear}
          label="Changes by category"
          open={open}
          onPress={press}
          details={details}
        />
      ) : (
        irregular.length === 0 &&
        smaller.length === 0 &&
        saved.length === 0 && (
          <Empty>
            {rows.length === 0
              ? "No spending in these months."
              : lastYear
                ? "Every category is the same as last year."
                : "Every category is at its usual."}
          </Empty>
        )
      )}
      {smaller.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-2.5">
          <p className="text-slate">
            {smaller.length} smaller {smaller.length === 1 ? "change" : "changes"}:{" "}
            {formatMoney(cents(smaller.reduce((t, c) => t + c.change, 0)), currency, { sign: "always" })} in all
          </p>
          <Button size="small" onPress={() => setAll(!all)}>
            {all ? "Hide smaller changes" : "Show smaller changes"}
          </Button>
        </div>
      )}
      {irregular.length > 0 && (
        <section aria-label="Not in most months" className="mt-6">
          <h2 className="text-subtitle font-bold">Not in most months</h2>
          <p className="mb-2 text-small text-slate">
            {money(irregular.reduce((t, c) => t + c.now, 0))} in categories with no usual amount, so it isn&rsquo;t
            counted above.
          </p>
          <RankedList
            rows={irregular.map((c) => ({
              id: c.categoryId,
              name: nameOf(c.categoryId),
              note: names.group.get(names.category.get(c.categoryId)?.groupId ?? ""),
              amount: c.now,
            }))}
            currency={currency}
            label="Spending not in most months"
            open={open}
            onPress={press}
            details={(row) => details(irregular.find((c) => c.categoryId === row.id)!)}
          />
        </section>
      )}
      {saved.length > 0 && (
        <section aria-label="Saved and withdrawn" className="mt-6">
          <h2 className="text-subtitle font-bold">Saved and withdrawn</h2>
          <p className="mb-2 text-small text-slate">
            Moving money to and from tracking accounts isn&rsquo;t spending, so it isn&rsquo;t counted above. Payments
            on a debt are.
          </p>
          <ChangeList
            changes={saved}
            nameOf={nameOf}
            currency={currency}
            lastYear={lastYear}
            label="Savings by category"
            open={openSaved}
            onPress={(id) => setOpenSaved(openSaved === id ? null : id)}
            details={(c) => details(c, true)}
            text={(c) => savedText(c, comparison, money)}
            neutral
          />
        </section>
      )}
    </Dims>
  );
}

/** For a report with no figures to show: no table under it, and nothing to export. */
const NO_TABLE: ReportTable = { columns: [], rows: [] };

/** Reports hand their table up to the screen, which shows it and exports it. One with a row per month has the latest first. */
function useReportTable(ctx: Context, table: ReportTable) {
  const key = JSON.stringify(table);
  const { onTable } = ctx;
  useEffect(() => {
    onTable(JSON.parse(key) as ReportTable);
  }, [key, onTable]);
}

function Heading({
  title,
  compare,
  note,
  figures,
  action,
}: {
  title: string;
  compare?: ReactNode;
  note?: string | undefined;
  figures?: { name: string; amount: string }[];
  action?: ReactNode;
}) {
  return (
    <div className="mb-2 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
          <p className="font-display text-amount font-extrabold">{title}</p>
          {figures && (
            <dl className="flex gap-6">
              {figures.map((f) => (
                <div key={f.name}>
                  <dt className="text-small text-slate">{f.name}</dt>
                  <dd className="tabular text-subtitle font-semibold">{f.amount}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        {compare && <p className="mt-1">{compare}</p>}
        {note && <p className="text-small text-slate">{note}</p>}
      </div>
      {action}
    </div>
  );
}

/** How a total compares with the same days earlier: "$84.10 more than Nov 1–21, up 17%". */
function Comparison({ ctx, now, before }: { ctx: Context; now: number; before: number }) {
  const today = useToday();
  if (!ctx.earlier) return null;
  const period = periodLabel(ctx.earlier, today);
  if (now === before) return <>The same as {period}</>;
  const percent = before > 0 ? Math.round((Math.abs(now - before) / before) * 100) : 0;
  return (
    <>
      <span className="font-semibold">{formatMoney(cents(Math.abs(now - before)), ctx.currency)}</span>{" "}
      {now > before ? "more" : "less"} than {period}
      {percent > 0 && `, ${now > before ? "up" : "down"} ${percent}%`}
    </>
  );
}

/** Holds a comparison's line while it loads, so the list under it doesn't move. */
const COMPARING = "\u00a0";

/** How many categories get a colour of their own on Over time. */
const MAX_SERIES = 5;

function TrendReport({ ctx }: { ctx: Context }) {
  const { spending, old, rows, keyOf, nameOf } = useSpending(ctx);
  const missing = useMissing(spending);
  const [picked, setPicked] = useState<string | null>(null);
  // From the first month with any spending, whatever categories are chosen: one that's been empty since then did cost nothing.
  const months = fromFirstUsed(ctx.months, new Set((spending.data?.rows ?? []).map((r) => r.month)));
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(keyOf(r.categoryId), (totals.get(keyOf(r.categoryId)) ?? 0) + r.amount);
  // Colour follows the entity: the largest over the whole range keep their slots; the rest are Other.
  const ranked = [...totals.entries()].filter(([, v]) => v !== 0).sort((a, b) => b[1] - a[1]);
  const named = ranked.slice(0, ranked.length > MAX_SERIES + 1 ? MAX_SERIES : MAX_SERIES + 1).map(([k]) => k);
  const index = new Map(months.map((m, i) => [m, i]));
  const series: (Series & { values: number[] })[] = named.map((key, i) => ({
    id: key,
    name: nameOf(key),
    color: named.length === 1 ? SINGLE : SERIES[i]!,
    values: months.map(() => 0),
  }));
  const other: Series & { values: number[] } = {
    id: "other",
    name: "Other",
    color: OTHER,
    values: months.map(() => 0),
  };
  for (const r of rows) {
    const i = index.get(r.month);
    if (i === undefined) continue;
    const s = series.find((x) => x.id === keyOf(r.categoryId)) ?? other;
    s.values[i]! += r.amount;
  }
  const values = new Map(ranked.map(([key]) => [key, months.map(() => 0)]));
  for (const r of rows) {
    const i = index.get(r.month);
    const of = values.get(keyOf(r.categoryId));
    if (i !== undefined && of) of[i]! += r.amount;
  }
  const all = other.values.some((v) => v !== 0) ? [...series, other] : series;

  const table: ReportTable = {
    columns: ["Month", ...all.map((s) => s.name), "Total"],
    rows: months
      .map((m, i) => [monthLabel(m), ...all.map((s) => s.values[i]!), all.reduce((t, s) => t + s.values[i]!, 0)])
      .reverse(),
    strong: all.length + 1,
    // Every category, also those the chart adds up as Other.
    full: {
      columns: ["Month", ...ranked.map(([key]) => nameOf(key)), "Total"],
      rows: months
        .map((m, i) => [
          monthLabel(m),
          ...ranked.map(([key]) => values.get(key)![i]!),
          all.reduce((t, s) => t + s.values[i]!, 0),
        ])
        .reverse(),
    },
  };
  useReportTable(ctx, missing ? NO_TABLE : table);

  if (spending.isError) return <Failed message={spending.error.message} onRetry={() => void spending.refetch()} />;
  if (missing) return <NoFigures />;
  const total = (of: string[]) => all.reduce((t, s) => t + of.reduce((sum, m) => sum + s.values[index.get(m)!]!, 0), 0);
  // The plan's first month and this one are usually partway, so an average of them says too little.
  const { from, to } = ctx.query;
  const { firstDate } = ctx.lookups;
  const full = fullMonths(months, { from: firstDate && firstDate > from ? firstDate : from, to });
  const average = full.length > 0 ? Math.round(total(full) / full.length) : null;
  // How the latest full month went, against that average.
  const latest = full.at(-1);
  const over = latest && average !== null && full.length > 1 ? total([latest]) - average : null;
  const note =
    average === null
      ? "No full month to average yet"
      : full.length === 1
        ? "The only full month in these dates"
        : `Average of ${full.length} full months`;
  return (
    <Dims old={old}>
      <Heading
        action={ctx.exporter}
        title={
          average === null
            ? `${formatMoney(cents(total(months)), ctx.currency)} spent`
            : `${formatMoney(cents(average), ctx.currency)} ${full.length === 1 ? `in ${monthLabel(full[0]!)}` : "a month"}`
        }
        compare={
          latest &&
          over !== null && (
            <>
              {monthLabel(latest)} was{" "}
              {over === 0 ? (
                "right on"
              ) : (
                <>
                  <span className="font-semibold">{formatMoney(cents(Math.abs(over)), ctx.currency)}</span>{" "}
                  {over > 0 ? "above" : "below"}
                </>
              )}{" "}
              average
            </>
          )
        }
        note={`${note}${ctx.search.mine ? ", your share only" : ""}.`}
      />
      {all.length === 0 ? (
        <Empty>No spending in these dates.</Empty>
      ) : (
        <div className="flex flex-col gap-3">
          {all.length > 1 && <SeriesLegend series={all} onPick={setPicked} />}
          <StackedByMonth
            data={months.map((month, i) => ({ month, ...Object.fromEntries(all.map((s) => [s.id, s.values[i]!])) }))}
            series={all}
            picked={picked}
            average={average !== null && full.length > 1 ? average : undefined}
            monthLabel={ctx.axisMonth}
            fullMonth={monthLabel}
            currency={ctx.currency}
            label="Spending each month, stacked by category"
          />
        </div>
      )}
    </Dims>
  );
}

function CashflowReport({ ctx }: { ctx: Context }) {
  const spendingOptions = spendingQuery(ctx.planId, {
    ...ctx.query,
    ...(ctx.search.mine ? { mine: "true" as const } : {}),
  });
  const spending = useQuery(spendingOptions);
  const spendingOld = useOld(spendingOptions.queryKey, spending);
  const incomeOptions = incomeQuery(ctx.planId, ctx.query);
  const income = useQuery(incomeOptions);
  const incomeOld = useOld(incomeOptions.queryKey, income);
  const spendingMissing = useMissing(spending);
  const incomeMissing = useMissing(income);
  // One without the other would make a net that's wrong.
  const missing = spendingMissing || incomeMissing;
  const months = fromFirstUsed(
    ctx.months,
    new Set([...(income.data?.rows ?? []), ...(spending.data?.rows ?? [])].map((r) => r.month)),
  );
  const index = new Map(months.map((m, i) => [m, i]));
  const inflow = months.map(() => 0);
  const outflow = months.map(() => 0);
  for (const r of income.data?.rows ?? []) if (index.has(r.month)) inflow[index.get(r.month)!]! += r.amount;
  for (const r of spending.data?.rows ?? []) if (index.has(r.month)) outflow[index.get(r.month)!]! += r.amount;
  const net = months.map((_, i) => inflow[i]! - outflow[i]!);
  const table: ReportTable = {
    columns: ["Month", "Income", "Spending", "Net"],
    rows: months.map((m, i) => [monthLabel(m), inflow[i]!, outflow[i]!, net[i]!]).reverse(),
    strong: 3,
  };
  useReportTable(ctx, missing ? NO_TABLE : table);
  const error = spending.error ?? income.error;
  if (error) {
    const retry = () => {
      for (const query of [spending, income]) if (query.isError) void query.refetch();
    };
    return <Failed message={error.message} onRetry={retry} />;
  }
  if (missing) return <NoFigures />;
  const totalNet = net.reduce((a, b) => a + b, 0);
  return (
    <Dims old={spendingOld || incomeOld}>
      <Heading
        action={ctx.exporter}
        title={`${formatMoney(cents(totalNet), ctx.currency, { sign: "always" })} net`}
        figures={[
          { name: "In", amount: formatMoney(cents(inflow.reduce((a, b) => a + b, 0)), ctx.currency) },
          { name: "Spent", amount: formatMoney(cents(outflow.reduce((a, b) => a + b, 0)), ctx.currency) },
        ]}
        note="Settle-up money isn't income."
      />
      <div className="flex flex-col gap-3">
        <Legend
          items={[
            { name: "Income", color: INCOME },
            { name: "Spending", color: SPENDING },
            { name: "Net", color: "var(--color-ink)", kind: "line" },
          ]}
        />
        <IncomeSpending
          data={months.map((month, i) => ({ month, income: inflow[i]!, spending: outflow[i]!, net: net[i]! }))}
          monthLabel={ctx.axisMonth}
          fullMonth={monthLabel}
          currency={ctx.currency}
          label="Income and spending each month, with the net"
        />
      </div>
    </Dims>
  );
}

function NetWorthReport({ ctx }: { ctx: Context }) {
  const from = netWorthFrom(ctx.months[0]!);
  const before = monthOf(from);
  const options = netWorthQuery(ctx.planId, { ...ctx.query, from });
  const worth = useQuery(options);
  const old = useOld(options.queryKey, worth);
  const missing = useMissing(worth);
  const today = useToday();
  // A month before the first in this range is only for the change, so it can't be where the chart starts.
  const months = fromFirstUsed(
    ctx.months,
    new Set((worth.data?.rows ?? []).filter((r) => r.balance !== 0).map((r) => r.month)),
  );
  const index = new Map(months.map((m, i) => [m, i]));
  const assets = months.map(() => 0);
  const debts = months.map(() => 0);
  for (const r of worth.data?.rows ?? []) {
    const i = index.get(r.month);
    if (i === undefined) continue;
    if (r.balance >= 0) assets[i]! += r.balance;
    else debts[i]! += r.balance;
  }
  const net = months.map((_, i) => assets[i]! + debts[i]!);
  const earlier = (worth.data?.rows ?? []).filter((r) => r.month === before);
  // Months left out at the start held nothing. Otherwise the plan's first month has nothing to compare with.
  const opening =
    months.length < ctx.months.length ? 0 : earlier.length > 0 ? earlier.reduce((t, r) => t + r.balance, 0) : null;
  const change = netWorthChanges(net, opening);
  const table: ReportTable = {
    columns: ["Month", "Assets", "Debts", "Net worth", "Change"],
    rows: months.map((m, i) => [monthLabel(m), assets[i]!, debts[i]!, net[i]!, change.months[i] ?? ""]).reverse(),
    signed: [4],
    strong: 3,
  };
  useReportTable(ctx, missing ? NO_TABLE : table);
  if (worth.isError) return <Failed message={worth.error.message} onRetry={() => void worth.refetch()} />;
  if (missing) return <NoFigures />;
  const last = net[net.length - 1] ?? 0;
  // A range can stop partway through its last month, as one that reaches today does.
  const { to } = ctx.query;
  const endOf = (month: string) =>
    month === monthOf(to) && !endsMonth(to) ? dayLabel(to, today) : `End of ${monthLabel(month)}`;
  const end = endOf(months[months.length - 1]!);
  // The plan's first month on its own has no change to show.
  const changed =
    opening === null && months.length === 1
      ? ""
      : `: ${formatMoney(cents(change.total), ctx.currency, { sign: "always" })} since the ${opening === null ? "end" : "start"} of ${monthLabel(months[0]!)}`;
  return (
    <Dims old={old}>
      <Heading action={ctx.exporter} title={formatMoney(cents(last), ctx.currency)} note={`${end}${changed}.`} />
      <div className="flex flex-col gap-3">
        <Legend
          items={[
            { name: "Assets", color: ASSETS_SCALE, kind: "scale" },
            { name: "Debts", color: DEBTS_SCALE, kind: "scale" },
            { name: "Net worth", color: "var(--color-ink)", kind: "line" },
          ]}
        />
        <NetWorth
          data={months.map((month, i) => ({ month, assets: assets[i]!, debts: debts[i]!, net: net[i]! }))}
          monthLabel={ctx.axisMonth}
          endOf={endOf}
          currency={ctx.currency}
          label="Assets, debts and net worth at the end of each month"
        />
      </div>
    </Dims>
  );
}

function IncomeReport({ ctx }: { ctx: Context }) {
  const options = incomeQuery(ctx.planId, ctx.query);
  const income = useQuery(options);
  const old = useOld(options.queryKey, income);
  const earlier = useQuery({ ...incomeQuery(ctx.planId, ctx.earlier ?? ctx.query), enabled: ctx.earlier !== null });
  const missing = useMissing(income);
  const [open, setOpen] = useState<string | null>(null);
  const totals = new Map<string, { name: string; amount: number }>();
  for (const r of income.data?.rows ?? []) {
    const key = r.payeeId ?? "none";
    const t = totals.get(key) ?? { name: r.payee, amount: 0 };
    t.amount += r.amount;
    totals.set(key, t);
  }
  const list = [...totals.entries()].filter(([, t]) => t.amount !== 0).sort((a, b) => b[1].amount - a[1].amount);
  const total = list.reduce((a, [, t]) => a + t.amount, 0);
  const table: ReportTable = {
    columns: ["Payee", "Income", "Share"],
    rows: list.map(([, t]) => [t.name, t.amount, shareOf(t.amount, total)]),
  };
  useReportTable(ctx, table);
  if (income.isError) return <Failed message={income.error.message} onRetry={() => void income.refetch()} />;
  if (missing) return <NoFigures />;
  const before = earlier.data?.rows ?? [];
  const waiting = income.isPlaceholderData || earlier.isPending || earlier.isPlaceholderData;
  const compare =
    ctx.earlier === null || earlier.isError ? undefined : waiting ? (
      COMPARING
    ) : before.length === 0 ? undefined : (
      <Comparison ctx={ctx} now={total} before={before.reduce((t, r) => t + r.amount, 0)} />
    );
  return (
    <Dims old={old}>
      <Heading
        action={ctx.exporter}
        title={`${formatMoney(cents(total), ctx.currency)} in`}
        compare={compare}
        note="Starting balances and settle-up money aren't income."
      />
      {list.length === 0 ? (
        <Empty>No income in these dates.</Empty>
      ) : (
        <RankedList
          rows={list.map(([key, t]) => ({ id: key, name: t.name, amount: t.amount }))}
          currency={ctx.currency}
          label="Income by payee"
          open={open}
          onPress={(key) => setOpen(open === key ? null : key)}
          details={(row) => <Lines ctx={ctx} filter={{ payeeId: row.id }} title={`Income from ${row.name}`} />}
        />
      )}
    </Dims>
  );
}

/** How many transactions an open row starts with. */
const LISTED = 10;

/** The transactions behind a row, newest first, each linking to its account. */
function Lines({
  ctx,
  filter,
  title,
  dates,
  heading,
}: {
  ctx: Context;
  filter: { categoryId?: string; payeeId?: string; only?: "spending" | "savings" };
  title: string;
  /** Other dates than the report's. */
  dates?: { from: string; to: string };
  /** Shown over the list, where there's more than one. */
  heading?: string | undefined;
}) {
  const today = useToday();
  const [all, setAll] = useState(false);
  const lines = useQuery(linesQuery(ctx.planId, { ...ctx.query, ...dates, ...filter }));
  const readOnly = useReadOnly();
  return (
    <section aria-label={title}>
      {heading && <h3 className="font-semibold">{heading}</h3>}
      {lines.isPending ? (
        readOnly ? (
          <NotSaved />
        ) : (
          <p className="text-slate">Loading…</p>
        )
      ) : lines.isError ? (
        <Failed size="small" message={lines.error.message} onRetry={() => void lines.refetch()} />
      ) : (
        <>
          <table className="w-full text-small">
            <thead className="text-slate">
              <tr>
                <th className="py-1 pr-3 text-left font-normal">Date</th>
                <th className="py-1 pr-3 text-left font-normal">Payee</th>
                <th className="hidden py-1 pr-3 text-left font-normal sm:table-cell">Account</th>
                <th className="hidden py-1 pr-3 text-left font-normal md:table-cell">Memo</th>
                <th className="py-1 text-right font-normal">Amount</th>
              </tr>
            </thead>
            <tbody>
              {lines.data.lines.slice(0, all ? undefined : LISTED).map((l) => (
                <tr key={l.lineId} className="border-t border-rule">
                  <td className="tabular py-1 pr-3 whitespace-nowrap text-slate">{dayLabel(l.date, today)}</td>
                  <td className="py-1 pr-3">
                    {l.payee ?? (l.transferAccount ? `Transfer: ${l.transferAccount}` : "")}
                  </td>
                  <td className="hidden py-1 pr-3 sm:table-cell">
                    <Link
                      to="/plans/$planId/accounts/$accountId"
                      params={{ planId: ctx.planId, accountId: l.accountId }}
                      className="underline-offset-2 hover:underline"
                    >
                      {l.account}
                    </Link>
                  </td>
                  <td className="hidden py-1 pr-3 text-slate md:table-cell">{l.memo ?? ""}</td>
                  <td className="tabular py-1 text-right whitespace-nowrap">
                    {formatMoney(cents(l.amount), ctx.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!all && lines.data.lines.length > LISTED && (
            <Button size="small" className="mt-2" onPress={() => setAll(true)}>
              {lines.data.more ? `Show the latest ${lines.data.lines.length}` : `Show all ${lines.data.lines.length}`}
            </Button>
          )}
          {all && lines.data.more && (
            <p className="mt-2 text-small text-slate">Showing the latest 500. Narrow the dates to see the rest.</p>
          )}
        </>
      )}
    </section>
  );
}
