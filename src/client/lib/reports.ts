/**
 * Reports' server data and the pieces every report shares (product plan §5.7): the date ranges, the
 * queries, and CSV export. Each report builds a `ReportTable` to export; those by month show it under their chart too.
 */
import { keepPreviousData, type QueryClient, queryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { addDays, dayLabel, daysBetween } from "../../domain/dates";
import { addMonths, type Month, monthLabel, monthOf, monthRange } from "../../domain/months";
import { call } from "./api";
import { planApi } from "./plan";
import type { Comparison } from "./whatChanged";

const reportApi = planApi.reports;

export type ReportKind = "spending" | "changes" | "trend" | "cashflow" | "net-worth" | "income";
export type RangePreset =
  | "this-month"
  | "last-month"
  | "3-months"
  | "12-months"
  | "this-year"
  | "last-year"
  | "all"
  | "custom";

export interface ReportSearch {
  report: ReportKind;
  range: RangePreset;
  /** Dates, for a custom range. */
  from?: string | undefined;
  to?: string | undefined;
  /** Account ids; all when empty. */
  accounts?: string[] | undefined;
  /** Category ids; all when empty. */
  categories?: string[] | undefined;
  /** My share only, on spending reports. */
  mine?: boolean | undefined;
  /** Spending by group rather than by category. */
  by?: "category" | "group" | undefined;
  /** What a month is compared with in What changed; the 6 months before when left out. */
  usual?: Exclude<Comparison, "6-months"> | undefined;
}

export const RANGE_LABELS: Record<RangePreset, string> = {
  "this-month": "This month",
  "last-month": "Last month",
  "3-months": "Last 3 months",
  "12-months": "Last 12 months",
  "this-year": "This year",
  "last-year": "Last year",
  all: "All time",
  custom: "Custom",
};

const lastDay = (month: Month) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};

/** A month's first and last dates. */
export const monthDates = (month: Month) => ({ from: `${month}-01`, to: lastDay(month) });

/** The dates a range covers, from today. "Last 12 months" is this month and the 11 before it. */
export function rangeDates(
  search: Pick<ReportSearch, "range" | "from" | "to">,
  today: string,
  firstDate: string | null,
): { from: string; to: string } {
  const month = monthOf(today);
  const year = today.slice(0, 4);
  switch (search.range) {
    case "this-month":
      return { from: `${month}-01`, to: lastDay(month) };
    case "last-month":
      return { from: `${addMonths(month, -1)}-01`, to: lastDay(addMonths(month, -1)) };
    case "3-months":
      return { from: `${addMonths(month, -2)}-01`, to: lastDay(month) };
    case "12-months":
      return { from: `${addMonths(month, -11)}-01`, to: lastDay(month) };
    case "this-year":
      return { from: `${year}-01-01`, to: `${year}-12-31` };
    case "last-year":
      return { from: `${Number(year) - 1}-01-01`, to: `${Number(year) - 1}-12-31` };
    case "all":
      return { from: firstDate ?? `${month}-01`, to: lastDay(month) };
    case "custom": {
      const from = search.from ?? `${addMonths(month, -11)}-01`;
      const to = search.to ?? lastDay(month);
      return from <= to ? { from, to } : { from: to, to: from };
    }
  }
}

/**
 * The dates a report covers. None goes past today, whatever the range: what's ahead hasn't happened yet.
 * Reports draw every month in their range, so a custom one starts no earlier than the plan's first month:
 * the address can hold any date, even one in the year 2.
 */
export function reportDates(
  search: Pick<ReportSearch, "range" | "from" | "to">,
  today: string,
  firstDate: string | null,
): { from: string; to: string } {
  const { from, to } = rangeDates(search, today, firstDate);
  const first = `${firstDate ? monthOf(firstDate) : addMonths(monthOf(today), -11)}-01`;
  const earliest = search.range === "custom" ? first : from;
  const within = (date: string) => {
    const started = date < earliest ? earliest : date;
    return started > today ? today : started;
  };
  return { from: within(from), to: within(to) };
}

/** Whether a date is the last of its month, so a month's figures up to it are the whole month's. */
export const endsMonth = (date: string) => date === lastDay(monthOf(date));

/** The months from the first with anything in it. All of them when none has. */
export function fromFirstUsed(months: Month[], used: ReadonlySet<Month>): Month[] {
  const first = months.findIndex((m) => used.has(m));
  return first > 0 ? months.slice(first) : months;
}

/**
 * How much net worth changed in each month, and in all of them, from what it was at the end of each.
 * `opening` is what it was before the first month. It's null in the plan's first month, which has nothing
 * to compare with: that month's change is null, and the total counts from its end.
 */
export function netWorthChanges(net: number[], opening: number | null): { months: (number | null)[]; total: number } {
  const start = opening ?? net[0] ?? 0;
  return {
    months: net.map((n, i) => (i > 0 ? n - net[i - 1]! : opening === null ? null : n - opening)),
    total: (net[net.length - 1] ?? start) - start,
  };
}

/** The months that dates cover from their first day to their last: the ones a monthly average can count. */
export const fullMonths = (months: Month[], { from, to }: { from: string; to: string }): Month[] =>
  months.filter((m) => `${m}-01` >= from && lastDay(m) <= to);

/** A date some months earlier, on the same day. A month's last day stays the last day, and a shorter month stops at its own. */
function monthsEarlier(date: string, count: number): string {
  const last = lastDay(addMonths(monthOf(date), -count));
  const same = `${monthOf(last)}-${date.slice(8)}`;
  return endsMonth(date) || same > last ? last : same;
}

/**
 * The dates to compare a report's with: the same days, earlier. December 1 to 21 goes with November 1 to
 * 21, so a month that isn't over isn't held against a whole one. A year goes with the year before it, and
 * dates that start partway through a month with as many days just before them. Null when the plan doesn't
 * go back that far: part of a period would look low.
 */
export function earlierDates(
  range: RangePreset,
  { from, to }: { from: string; to: string },
  firstDate: string | null,
): { from: string; to: string } | null {
  if (range === "all" || !firstDate) return null;
  let earlier: { from: string; to: string };
  if (from.endsWith("-01")) {
    const count = range === "this-year" || range === "last-year" ? 12 : monthRange(monthOf(from), monthOf(to)).length;
    earlier = { from: `${addMonths(monthOf(from), -count)}-01`, to: monthsEarlier(to, count) };
  } else {
    earlier = { from: addDays(from, -daysBetween(from, to) - 1), to: addDays(from, -1) };
  }
  return earlier.from >= firstDate ? earlier : null;
}

/** Dates as a period to read: "November 2026", "2025", "Nov 1–21" or "Jul 1 to Sep 21", with the year when it isn't this one. */
export function periodLabel({ from, to }: { from: string; to: string }, today: string): string {
  if (from.endsWith("-01") && endsMonth(to)) {
    if (monthOf(from) === monthOf(to)) return monthLabel(monthOf(from));
    if (from.endsWith("-01-01") && to === `${from.slice(0, 4)}-12-31`) return from.slice(0, 4);
  }
  const start = from.slice(0, 4) === to.slice(0, 4) ? dayLabel(from, from) : dayLabel(from, today);
  if (from === to) return dayLabel(from, today);
  if (monthOf(from) !== monthOf(to)) return `${start} to ${dayLabel(to, today)}`;
  return `${start}–${Number(to.slice(8))}${to.slice(0, 4) === today.slice(0, 4) ? "" : `, ${to.slice(0, 4)}`}`;
}

export interface RangeQuery {
  from: string;
  to: string;
  accounts?: string | undefined;
}

export const toQuery = (dates: { from: string; to: string }, accounts: string[] | undefined): RangeQuery => ({
  ...dates,
  ...(accounts && accounts.length > 0 ? { accounts: accounts.join(",") } : {}),
});

/** Net worth is read from the month before the range as well, which the first month's change is from. */
export const netWorthFrom = (first: Month) => `${addMonths(first, -1)}-01`;

export type ReportLookups = InferResponseType<typeof reportApi.lookups.$get, 200>;

const keys = (planId: string, name: string, query: object) => ["plan", planId, "reports", name, query] as const;

export const lookupsQuery = (planId: string) =>
  queryOptions({
    queryKey: ["plan", planId, "reports", "lookups"] as const,
    queryFn: () => call(reportApi.lookups.$get({ param: { planId } })),
  });

/** Spending by month and category: every category's, or only the one asked for. */
export const spendingQuery = (
  planId: string,
  query: RangeQuery & { mine?: "true" | undefined; categoryId?: string | undefined },
) =>
  queryOptions({
    queryKey: keys(planId, "spending", query),
    queryFn: () => call(reportApi.spending.$get({ param: { planId }, query })),
    placeholderData: keepPreviousData,
  });

/** Spending by month and category, every month only as far in as the range's last day. */
export const sameDaysQuery = (planId: string, query: RangeQuery & { mine?: "true" | undefined }) =>
  queryOptions({
    queryKey: keys(planId, "same-days", query),
    queryFn: () => call(reportApi["same-days"].$get({ param: { planId }, query })),
    placeholderData: keepPreviousData,
  });

export const incomeQuery = (planId: string, query: RangeQuery) =>
  queryOptions({
    queryKey: keys(planId, "income", query),
    queryFn: () => call(reportApi.income.$get({ param: { planId }, query })),
    placeholderData: keepPreviousData,
  });

export const netWorthQuery = (planId: string, query: RangeQuery) =>
  queryOptions({
    queryKey: keys(planId, "net-worth", query),
    queryFn: () => call(reportApi["net-worth"].$get({ param: { planId }, query })),
    placeholderData: keepPreviousData,
  });

export const linesQuery = (
  planId: string,
  query: RangeQuery & { categoryId?: string; payeeId?: string; only?: "spending" | "savings" },
) =>
  queryOptions({
    queryKey: keys(planId, "lines", query),
    queryFn: () => call(reportApi.lines.$get({ param: { planId }, query })),
  });

/**
 * Loads the figures a report starts with, when the address says all they need, so a first visit asks for them along
 * with the lists rather than after them. Not when they need the plan's first date, which comes with the lists: for
 * all time, a custom range, and What changed, which reads only the plan's full months. Each has to be the query the
 * report itself makes, or it's read twice.
 */
export function loadFigures(queryClient: QueryClient, planId: string, search: ReportSearch, today: string) {
  const { report, range, accounts, mine } = search;
  if (report === "changes" || range === "all" || range === "custom") return;
  const dates = reportDates(search, today, null);
  const query = toQuery(dates, accounts);
  if (report === "spending" || report === "trend" || report === "cashflow")
    void queryClient.prefetchQuery(spendingQuery(planId, { ...query, ...(mine ? { mine: "true" as const } : {}) }));
  if (report === "income" || report === "cashflow") void queryClient.prefetchQuery(incomeQuery(planId, query));
  if (report === "net-worth")
    void queryClient.prefetchQuery(netWorthQuery(planId, { ...query, from: netWorthFrom(monthOf(dates.from)) }));
}

/** A report's figures as a table: what Export CSV writes, and for a report by month, what's shown under its chart. */
export interface ReportTable {
  columns: string[];
  /** Strings as shown; numbers are amounts in cents, written to CSV as plain decimals. */
  rows: (string | number)[][];
  /** Columns of changes, by position: shown with a plus when they go up. */
  signed?: number[];
  /** The column that sums up the others, by position: shown in bold. */
  strong?: number;
  /** What Export CSV writes, where that's more than there's room to show. */
  full?: { columns: string[]; rows: (string | number)[][] };
}

const csvCell = (value: string) => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

/**
 * Text a spreadsheet would run as a formula, such as a payee called "=1+1", with the apostrophe that makes it text.
 * A share such as "−5.0%" is only a number, with the hyphen spreadsheets read as a minus sign.
 */
function asText(value: string): string {
  if (/^[−-][\d.]+%$/.test(value)) return `-${value.slice(1)}`;
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** The table as CSV, amounts as plain decimals in the plan's minor unit ("1234.56"). */
export function toCsv(table: Pick<ReportTable, "columns" | "rows">, minorUnits: number): string {
  const amount = (cents: number) => (minorUnits === 0 ? String(cents) : (cents / 10 ** minorUnits).toFixed(minorUnits));
  const lines = [
    table.columns,
    ...table.rows.map((row) => row.map((cell) => (typeof cell === "number" ? amount(cell) : asText(cell)))),
  ];
  return lines.map((line) => line.map((cell) => csvCell(String(cell))).join(",")).join("\r\n") + "\r\n";
}

export function downloadCsv(filename: string, csv: string) {
  // Excel reads a CSV as UTF-8 only when it starts with a byte-order mark.
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
