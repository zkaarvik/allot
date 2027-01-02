/**
 * A category's details, beside the plan or on a phone in a sheet over it (product plan §5.1): what's available and the sum behind it, its spending by
 * month, then what Assigned could be instead, right after what helps choose it, and the month's newest transactions.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { Button as AriaButton } from "react-aria-components";
import { closerToZero } from "../../domain/assignLimit";
import { dayLabel } from "../../domain/dates";
import { type Cents, cents, negate } from "../../domain/money";
import { addMonths, type Month, monthLabel, monthName, monthRange } from "../../domain/months";
import { useReadOnly } from "../lib/connection";
import type { MonthCategory } from "../lib/plan";
import { linesQuery, monthDates, spendingQuery } from "../lib/reports";
import { useThisMonth, useToday } from "../lib/thisMonth";
import { Blank } from "../ui/Blank";
import { Button } from "../ui/Button";
import { clipped } from "../ui/clipped";
import { cx } from "../ui/cx";
import { keepFocus } from "../ui/focus";
import { Money } from "../ui/Money";
import { NotSaved } from "../ui/NotSaved";
import { Panel } from "../ui/Panel";
import { Check, Cross } from "../ui/icons";
import { MoveMoney, type Pot } from "./MoveMoney";
import { OwedLink } from "./OwedLink";
import { averageLabel, quickAssignOptions } from "./quickAssign";

/** How many months of spending are shown, up to the open one. */
const MONTHS = 6;
/** How many of the month's transactions are listed; a link opens the rest. */
const LISTED = 5;
/** How many amounts Assigned could be set to are left room for while the month loads: a category without a target has these. */
const USUAL_OPTIONS = 4;

interface CategoryDetailsProps {
  /** For the category's name in the plan, which opens this. */
  id: string;
  planId: string;
  month: Month;
  category: MonthCategory;
  groupName: string;
  categories: MonthCategory[];
  waiting: Cents;
  onMove: (from: Pot, to: Pot, amount: Cents) => void;
  onAssign: (amount: Cents) => void;
  /** Why more can't be assigned, in a month too far ahead. */
  limit: string | null;
  /** The menu of ways to change the category. */
  menu: ReactNode;
  onClose: () => void;
}

export function CategoryDetails({
  id,
  planId,
  month,
  category,
  groupName,
  categories,
  waiting,
  onMove,
  onAssign,
  limit,
  menu,
  onClose,
}: CategoryDetailsProps) {
  const headingId = useId();
  const readOnly = useReadOnly();
  const today = useThisMonth();
  const available = cents(category.available);
  const pot: Pot = { kind: "category", category };
  const spending = category.role === "spending";
  return (
    <Panel
      id={id}
      aria-labelledby={headingId}
      className="flex flex-col gap-3 max-sm:gap-4 max-sm:bg-transparent max-sm:p-0"
    >
      <Heading id={headingId} name={category.name} groupName={groupName} menu={menu} onClose={onClose} />

      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <span className="block text-small text-slate">{available < 0 ? "Overspent" : "Available"}</span>
          <Money
            amount={available}
            tone="balance"
            className="block font-display text-[1.625rem] leading-tight font-extrabold"
          />
        </div>
        <MoveMoney
          request={
            available < 0
              ? { fixed: pot, direction: "to", amount: negate(available) }
              : { fixed: pot, direction: "from", amount: available }
          }
          categories={categories}
          waiting={waiting}
          onMove={onMove}
        >
          <Button saves size="small" isDisabled={limit !== null} variant={available < 0 ? "primary" : "secondary"}>
            {available < 0 ? "Cover" : "Move money"}
          </Button>
        </MoveMoney>
      </div>

      {/* These add up to what's available. */}
      <dl className="text-small">
        <Figure
          label={`Carried from ${monthName(addMonths(month, -1), today)}`}
          amount={cents(category.available - category.assigned - category.activity)}
        />
        <Figure label="Assigned" amount={cents(category.assigned)} signed />
        <Figure label="Spent" amount={cents(category.activity)} signed />
      </dl>
      {category.owed !== 0 && (
        <OwedLink planId={planId} category={category} className="-mt-1.5 self-start text-small" />
      )}

      {spending && <SpentByMonth planId={planId} month={month} category={category} />}

      {spending && (
        <Section title="Set Assigned to">
          {/* The one that's chosen turns off. */}
          <ul ref={keepFocus} className="mt-1.5 flex flex-col gap-1">
            {quickAssignOptions(category).map((option) => {
              const current = option.amount === category.assigned;
              return (
                <li key={option.id}>
                  <AriaButton
                    isDisabled={
                      readOnly || current || (limit !== null && !closerToZero(category.assigned, option.amount))
                    }
                    onPress={() => onAssign(option.amount)}
                    className={cx(
                      "flex min-h-7 w-full cursor-default items-center gap-2 rounded-control border px-2 text-left max-sm:min-h-11 max-sm:px-3 outline-none transition-colors data-focus-visible:outline-2 data-focus-visible:-outline-offset-1 data-focus-visible:outline-focus",
                      current
                        ? "border-rule"
                        : "border-edge/60 bg-raised data-disabled:opacity-50 data-hovered:border-edge-strong data-pressed:scale-[0.99]",
                    )}
                  >
                    <span className="min-w-0 flex-1">{option.label}</span>
                    {current && (
                      <span title="Current" className="flex-none text-slate">
                        <Check className="size-3.5" />
                        <span className="sr-only">Current</span>
                      </span>
                    )}
                    <Money amount={option.amount} className="flex-none" />
                  </AriaButton>
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      <Transactions planId={planId} month={month} categoryId={category.id} />
    </Panel>
  );
}

interface LoadingProps extends Pick<CategoryDetailsProps, "id" | "planId" | "month" | "groupName" | "onClose"> {
  category: Pick<MonthCategory, "id" | "name" | "role">;
}

/** The details while the month loads: the category's name, and blanks for what the month will say. */
export function CategoryDetailsLoading({ id, planId, month, category, groupName, onClose }: LoadingProps) {
  const headingId = useId();
  const today = useThisMonth();
  return (
    <Panel id={id} aria-labelledby={headingId} aria-busy="true" className="flex flex-col gap-3">
      <Heading id={headingId} name={category.name} groupName={groupName} onClose={onClose} />
      <div>
        <span className="block text-small text-slate">Available</span>
        <span className="block text-[1.625rem] leading-tight">
          <Blank className="w-28" />
        </span>
      </div>
      <dl className="text-small">
        <Figure label={`Carried from ${monthName(addMonths(month, -1), today)}`} amount={null} />
        <Figure label="Assigned" amount={null} />
        <Figure label="Spent" amount={null} />
      </dl>
      {category.role === "spending" && (
        <>
          <SpentByMonth planId={planId} month={month} category={{ id: category.id }} />
          <Section title="Set Assigned to">
            <ul aria-hidden="true" className="mt-1.5 flex flex-col gap-1">
              {Array.from({ length: USUAL_OPTIONS }, (_, i) => (
                <li key={i} className="h-7 rounded-control border border-rule" />
              ))}
            </ul>
          </Section>
        </>
      )}
      <Transactions planId={planId} month={month} categoryId={category.id} />
    </Panel>
  );
}

function Heading({
  id,
  name,
  groupName,
  menu,
  onClose,
}: {
  id: string;
  name: string;
  groupName: string;
  menu?: ReactNode;
  onClose: () => void;
}) {
  return (
    <div className="flex items-start gap-1">
      <div className="min-w-0 flex-1">
        <h2 id={id} className="font-display text-title leading-tight font-bold break-words">
          {name}
        </h2>
        <p className="text-small text-slate">{groupName}</p>
      </div>
      {menu}
      <AriaButton
        aria-label="Close the details"
        onPress={onClose}
        className="grid size-7 flex-none place-items-center rounded-tab outline-none max-sm:-mr-2.5 max-sm:size-11 data-focus-visible:outline-2 data-focus-visible:outline-focus data-hovered:bg-ink/5"
      >
        <Cross className="size-4" />
      </AriaButton>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="mb-0.5 font-semibold max-sm:font-display max-sm:text-subtitle">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Figure({ label, amount, signed = false }: { label: string; amount: Cents | null; signed?: boolean }) {
  return (
    <div className="flex min-h-[22px] items-center justify-between gap-3">
      <dt className="text-slate">{label}</dt>
      <dd>
        {amount === null ? <Blank className="w-14" /> : <Money amount={amount} tone={signed ? "signed" : "plain"} />}
      </dd>
    </div>
  );
}

/**
 * The open month against the ones before it, with a line at their average (`averageSpent`). Grey, as a longer bar here is
 * more spent, where a slot's green is more left. It asks for this category only, and keeps its space while that loads.
 * Without a connection that never comes, so it says it isn't saved instead.
 */
function SpentByMonth({
  planId,
  month,
  category,
}: {
  planId: string;
  month: Month;
  /** Without `averageSpent` while the month loads. */
  category: Pick<MonthCategory, "id"> & Partial<Pick<MonthCategory, "averageSpent">>;
}) {
  const first = addMonths(month, 1 - MONTHS);
  const spending = useQuery(
    spendingQuery(planId, { from: monthDates(first).from, to: monthDates(month).to, categoryId: category.id }),
  );
  // While another month's or category's figures load, the ones it has are the last one's.
  const rows = spending.isPlaceholderData ? undefined : spending.data?.rows;
  const unsaved = useReadOnly() && !rows;
  const months = monthRange(first, month).map((m) => ({
    month: m,
    amount: cents(rows?.find((r) => r.month === m)?.amount ?? 0),
  }));
  const average = cents(category.averageSpent?.amount ?? 0);
  const most = Math.max(1, average, ...months.map((m) => m.amount));
  const share = (amount: number) => `${(Math.max(0, amount) / most) * 100}%`;
  return (
    <Section title="Spent by month">
      {spending.isError ? (
        <p className="text-small text-negative">{spending.error.message}</p>
      ) : unsaved ? (
        <NotSaved />
      ) : (
        <>
          <ul aria-busy={!rows || undefined}>
            {months.map((m) => (
              <li key={m.month} className="grid min-h-6 grid-cols-[32px_minmax(0,1fr)_84px] items-center gap-2">
                <span className={m.month === month ? "font-semibold" : "text-slate"}>
                  <span aria-hidden="true">{monthLabel(m.month).slice(0, 3)}</span>
                  <span className="sr-only">{monthLabel(m.month)}</span>
                </span>
                <span aria-hidden="true" className="relative flex items-center self-stretch">
                  <span className="h-2.5 w-full overflow-hidden rounded-round bg-well">
                    <span
                      className={cx("block h-full rounded-round", m.month === month ? "bg-slate" : "bg-edge")}
                      style={{ width: share(m.amount) }}
                    />
                  </span>
                  {/* As tall as the row, so the rows' pieces make one line. */}
                  {rows && average > 0 && (
                    <span
                      className="absolute inset-y-0 w-px -translate-x-1/2 bg-ink"
                      style={{ left: share(average) }}
                    />
                  )}
                </span>
                <span className={cx("text-right", m.month === month ? "font-semibold" : "text-slate")}>
                  {rows && <Money amount={m.amount} />}
                </span>
              </li>
            ))}
          </ul>
          {category.averageSpent === undefined && (
            <p className="mt-1 text-small">
              <Blank className="w-36" />
            </p>
          )}
          {category.averageSpent && average > 0 && (
            <p className="mt-1 flex items-center gap-2 text-small text-slate">
              <span aria-hidden="true" className="h-3.5 w-px flex-none bg-ink" />
              <span>
                {averageLabel(category.averageSpent.months)} <Money amount={average} />
              </span>
            </p>
          )}
        </>
      )}
    </Section>
  );
}

function Transactions({ planId, month, categoryId }: { planId: string; month: Month; categoryId: string }) {
  const today = useToday();
  const thisMonth = useThisMonth();
  const dates = monthDates(month);
  const query = useQuery(linesQuery(planId, { ...dates, categoryId }));
  const lines = query.data?.lines ?? [];
  const unsaved = useReadOnly() && query.isPending;
  const filters = { categories: [categoryId], range: "custom" as const, ...dates };
  const link = "rounded-tab outline-none focus-visible:outline-2 focus-visible:outline-focus";
  return (
    <Section title={`Transactions in ${monthName(month, thisMonth)}`}>
      {query.isError && <p className="text-small text-negative">{query.error.message}</p>}
      {query.isSuccess && lines.length === 0 && <p className="text-slate">None</p>}
      {unsaved && <NotSaved />}
      {/* The dates' column is as wide as the longest of them. */}
      <ul
        aria-busy={(query.isPending && !unsaved) || undefined}
        className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2"
      >
        {lines.slice(0, LISTED).map((line, i) => {
          // A day's date shows once, on its first transaction.
          const sameDay = lines[i - 1]?.date === line.date;
          return (
            <li
              key={line.lineId}
              className={cx(
                "col-span-full grid min-h-7 grid-cols-subgrid items-center border-t first:border-t-0 max-sm:min-h-11",
                sameDay ? "border-transparent" : "border-rule",
              )}
            >
              <span className="tabular whitespace-nowrap text-slate">
                <span className={cx(sameDay && "sr-only")}>{dayLabel(line.date, today)}</span>
              </span>
              {/* Its account, with the category's transactions for the month. */}
              <Link
                to="/plans/$planId/accounts/$accountId"
                params={{ planId, accountId: line.accountId }}
                search={filters}
                {...clipped(line.account)}
                className={`truncate hover:underline max-sm:py-2.5 ${link}`}
              >
                {line.payee ?? line.memo ?? "No payee"}
              </Link>
              <Money amount={cents(line.amount)} tone="flow" className="text-right" />
            </li>
          );
        })}
      </ul>
      {lines.length > LISTED && (
        <Link
          to="/plans/$planId/accounts"
          params={{ planId }}
          search={{ ...filters, view: "all" }}
          className={`mt-1 inline-block max-sm:py-2.5 font-semibold underline underline-offset-2 ${link}`}
        >
          {query.data?.more ? "See all" : `See all ${lines.length}`}
        </Link>
      )}
    </Section>
  );
}
