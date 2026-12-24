/**
 * What changed's list (product plan §5.7): each category's change from its usual, as a bar from one line
 * down the whole list, to the right for more and to the left for less. A row opens on its months.
 * More is marigold and less is sage: brick means overspent, which spending more than usual isn't.
 */
import { type ReactNode, useId } from "react";
import { cents, type CurrencyCode, formatMoney, minorUnits } from "../../domain/money";
import { type Month, monthLabel } from "../../domain/months";
import type { Change } from "../lib/whatChanged";
import { cx } from "../ui/cx";
import { compactMoney } from "./charts";

const MORE = "var(--color-marigold)";
const LESS = "var(--color-chart-single)";
/** Savings, where neither way is spending more. */
const NEUTRAL = "var(--color-chart-spending)";
const colourOf = (change: number) => (change > 0 ? MORE : LESS);

/** On a phone the bar goes under the words. The heading's row and the changes share these columns, so the line is in one place. */
const columns =
  "grid grid-cols-[0.75rem_minmax(0,1fr)_auto] items-center gap-x-2 sm:grid-cols-[0.75rem_minmax(0,15rem)_minmax(0,1fr)_7rem]";
const barCell = "relative col-span-2 col-start-2 sm:col-span-1 sm:col-start-3 sm:row-start-1";

/** Where the usual line is across the bars, as a percentage, and how much of the width a cent takes. */
export function barScale(changes: readonly number[]) {
  const more = Math.max(0, ...changes);
  const less = Math.max(0, ...changes.map((c) => -c));
  // Room for the headings on both sides, even when everything went one way.
  const line = Math.min(80, Math.max(20, more + less > 0 ? (less / (more + less)) * 100 : 50));
  const perCent = Math.min(more > 0 ? (100 - line) / more : Infinity, less > 0 ? line / less : Infinity);
  return { line, width: (change: number) => (Number.isFinite(perCent) ? Math.abs(change) * perCent : 0) };
}

export function ChangeList({
  changes,
  nameOf,
  currency,
  lastYear,
  label,
  open,
  onPress,
  details,
  text,
  neutral,
}: {
  changes: Change[];
  nameOf: (categoryId: string) => string;
  currency: CurrencyCode;
  /** The amounts are compared with last year's, rather than with what's usual. */
  lastYear: boolean;
  label: string;
  open: string | null;
  onPress: (categoryId: string) => void;
  details: (change: Change) => ReactNode;
  /** What a row says under its name, when it isn't what was spent. */
  text?: (change: Change) => string;
  /** In one quiet colour, for changes that aren't spending. */
  neutral?: boolean;
}) {
  const id = useId();
  const { line, width } = barScale(changes.map((c) => c.change));
  // Clear of the words over the line.
  const beside = lastYear ? "2.5rem" : "1.75rem";
  return (
    <div>
      <div aria-hidden="true" className={cx(columns, "pb-1 text-small text-slate")}>
        <span className={cx(barCell, "h-5")}>
          <span className="absolute" style={{ right: `calc(${100 - line}% + ${beside})` }}>
            Less
          </span>
          <span
            className="absolute -translate-x-1/2 whitespace-nowrap font-semibold text-ink"
            style={{ left: `${line}%` }}
          >
            {lastYear ? "Last year" : "Usual"}
          </span>
          <span className="absolute" style={{ left: `calc(${line}% + ${beside})` }}>
            More
          </span>
        </span>
      </div>
      <ul aria-label={label}>
        {changes.map((c, i) => {
          const isOpen = open === c.categoryId;
          return (
            <li key={c.categoryId} className="border-t border-rule">
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={isOpen ? `${id}-${i}` : undefined}
                onClick={() => onPress(c.categoryId)}
                className={cx(
                  columns,
                  "-mx-2.5 w-[calc(100%+1.25rem)] cursor-default gap-y-1.5 rounded-tab px-2.5 py-2 text-left outline-none hover:bg-raised/60 focus-visible:outline-2 focus-visible:outline-focus sm:py-0",
                )}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 12 12"
                  className={cx("size-3 text-slate transition-transform", isOpen && "rotate-90")}
                >
                  <path
                    d="M4.5 2.5 8 6l-3.5 3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="min-w-0 sm:py-1.5">
                  <span className="block truncate font-semibold">{nameOf(c.categoryId)}</span>{" "}
                  <span className="tabular block text-small text-slate">
                    {text
                      ? text(c)
                      : `${formatMoney(cents(c.now), currency)}, ${lastYear ? "was" : "usually"} ${formatMoney(cents(c.usual), currency)}`}
                  </span>
                </span>
                <span aria-hidden="true" className={cx(barCell, "row-start-2 h-3 sm:h-full")}>
                  {/* As tall as the row on a wider screen, so the rows' pieces make one line. */}
                  <span className="absolute -inset-y-1 w-px bg-edge-strong sm:inset-y-0" style={{ left: `${line}%` }} />
                  <span
                    className={cx(
                      "absolute inset-y-0 min-w-[3px] sm:inset-y-auto sm:top-1/2 sm:h-3.5 sm:-translate-y-1/2",
                      c.change > 0 ? "ml-px rounded-r-[4px]" : "rounded-l-[4px]",
                    )}
                    style={{
                      ...(c.change > 0 ? { left: `${line}%` } : { right: `${100 - line}%` }),
                      width: `${width(c.change)}%`,
                      background: neutral ? NEUTRAL : colourOf(c.change),
                    }}
                  />
                </span>
                <span className="tabular col-start-3 row-start-1 text-right font-semibold whitespace-nowrap sm:col-start-4">
                  {formatMoney(cents(c.change), currency, { sign: "always" })}
                </span>
              </button>
              {isOpen && (
                <div id={`${id}-${i}`} className="pb-4 pl-5">
                  {details(c)}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const short = new Intl.DateTimeFormat("en-CA", { month: "short", timeZone: "UTC" });
const shortMonth = (month: Month) => short.format(new Date(`${month}-01T00:00:00Z`)).replace(".", "");

/** Short enough for a narrow column: "$271", or "$2.8K". */
const columnAmount = (amount: number, currency: CurrencyCode) => {
  const unit = 10 ** minorUnits(currency);
  return compactMoney(
    Math.abs(amount) < 1_000 * unit ? (Math.round(amount / unit) || 0) * unit : amount,
    currency,
  ).replace("-", "−");
};

const HISTORY_HEIGHT = 72;
const AMOUNT_HEIGHT = 18;

/** With more months than this, a phone's columns are too narrow for each to have its amount. */
const ROOM_ON_PHONE = 7;

/**
 * A category's months as small columns, each with its amount, and a dashed line at what the last one is
 * compared with. `lineName` says what that is.
 */
export function MonthHistory({
  change,
  months,
  currency,
  label,
  lineName,
  neutral,
}: {
  change: Change;
  months: Month[];
  currency: CurrencyCode;
  label: string;
  lineName: string;
  neutral?: boolean;
}) {
  const many = months.length > ROOM_ON_PHONE;
  const highest = Math.max(0, change.usual, ...change.history);
  const lowest = Math.min(0, change.usual, ...change.history);
  const height = (amount: number) => (Math.abs(amount) / Math.max(1, highest - lowest)) * HISTORY_HEIGHT;
  // Down from the top: amounts over the columns, the columns, zero, then columns for money that came in with theirs under them.
  const zero = AMOUNT_HEIGHT + height(highest);
  const bottom = zero + height(lowest) + (change.history.some((amount) => amount < 0) ? AMOUNT_HEIGHT : 0);
  const line = change.usual < 0 ? zero + height(change.usual) : zero - height(change.usual);
  /** Where an amount goes: past its column's end, and past the line too when the column stops short of it. */
  const amountTop = (amount: number) =>
    amount < 0
      ? Math.max(zero + height(amount), change.usual < 0 ? line : 0) + 2
      : Math.min(zero - height(amount), change.usual > 0 ? line : zero) - AMOUNT_HEIGHT;
  return (
    <div className={many ? "max-w-[40rem]" : "max-w-[24rem]"}>
      <ul aria-label={label} className={cx("relative flex", many ? "gap-1 sm:gap-1.5" : "gap-1.5")}>
        {months.map((month, i) => {
          const amount = change.history[i]!;
          const last = i === months.length - 1;
          return (
            <li
              key={month}
              className={cx(
                "flex min-w-0 flex-1 flex-col items-center text-[0.75rem] leading-4",
                last ? "font-semibold" : "text-slate",
              )}
            >
              <span className="sr-only">
                {monthLabel(month)}: {formatMoney(cents(amount), currency)}
              </span>
              <span aria-hidden="true" className="relative block w-full" style={{ height: bottom }}>
                <span
                  className={cx(
                    "tabular absolute left-1/2 -translate-x-1/2 whitespace-nowrap",
                    many && !last && "max-sm:hidden",
                  )}
                  style={{ top: amountTop(amount) }}
                >
                  {columnAmount(amount, currency)}
                </span>
                <span
                  className={cx(
                    "absolute inset-x-0 mx-auto max-w-7",
                    amount < 0 ? "rounded-b-[3px]" : "rounded-t-[3px]",
                  )}
                  style={{
                    top: amount < 0 ? zero : zero - height(amount),
                    height: height(amount),
                    background: last ? (neutral ? NEUTRAL : colourOf(change.change)) : "var(--color-edge)",
                  }}
                />
              </span>
              <span aria-hidden="true" className="mt-1">
                {many ? (
                  <>
                    <span className="sm:hidden">{shortMonth(month).slice(0, 1)}</span>
                    <span className="max-sm:hidden">{shortMonth(month)}</span>
                  </>
                ) : (
                  shortMonth(month)
                )}
              </span>
            </li>
          );
        })}
        {lowest < 0 && (
          <li
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 h-px bg-edge-strong"
            style={{ top: zero }}
          />
        )}
        {change.usual !== 0 && (
          <li
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 border-t border-dashed border-ink"
            style={{ top: line }}
          />
        )}
      </ul>
      {change.usual !== 0 && (
        <p className="mt-1.5 flex items-center gap-2 text-small text-slate">
          <span aria-hidden="true" className="w-4 flex-none border-t border-dashed border-ink" />
          {lineName} {formatMoney(cents(change.usual), currency)}
        </p>
      )}
    </div>
  );
}
