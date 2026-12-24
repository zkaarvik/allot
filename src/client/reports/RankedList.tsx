/**
 * Figures ranked largest first (spending by category, income by payee), each with a bar, its amount and
 * its share of the total. A row either opens what's behind it, right under it, or goes somewhere narrower.
 */
import { type ReactNode, useId } from "react";
import { cents, type CurrencyCode, formatMoney } from "../../domain/money";
import { cx } from "../ui/cx";

export interface RankedRow {
  id: string;
  name: string;
  /** Quieter, beside the name: a category's group. */
  note?: string | undefined;
  amount: number;
}

/** A part of a total as a percentage with one decimal. Nothing when the total isn't above zero. */
export const shareOf = (amount: number, total: number) =>
  total > 0 ? `${Math.round((amount / total) * 1000) / 10}%` : "";

export function RankedList({
  rows,
  currency,
  label,
  onPress,
  open,
  details,
}: {
  rows: RankedRow[];
  currency: CurrencyCode;
  label: string;
  onPress: (id: string) => void;
  /** The row that's open, when rows open in place. */
  open?: string | null | undefined;
  /** What an open row shows under it. Without it, pressing a row goes somewhere else. */
  details?: ((row: RankedRow) => ReactNode) | undefined;
}) {
  const id = useId();
  const total = rows.reduce((t, r) => t + r.amount, 0);
  const most = Math.max(...rows.map((r) => r.amount), 1);
  return (
    <ul aria-label={label}>
      {rows.map((row, i) => {
        const isOpen = details !== undefined && open === row.id;
        const share = shareOf(row.amount, total);
        return (
          <li key={row.id} className="border-t border-rule first:border-t-0">
            <button
              type="button"
              aria-expanded={details ? isOpen : undefined}
              aria-controls={isOpen ? `${id}-${i}` : undefined}
              onClick={() => onPress(row.id)}
              className="-mx-2.5 grid min-h-11 w-[calc(100%+1.25rem)] cursor-default grid-cols-[0.75rem_minmax(0,1fr)_auto_3.25rem] items-center gap-x-2 gap-y-1 rounded-tab px-2.5 py-1.5 text-left outline-none hover:bg-raised/60 focus-visible:outline-2 focus-visible:outline-focus sm:min-h-8 sm:grid-cols-[0.75rem_minmax(0,15rem)_minmax(0,1fr)_7rem_3.25rem]"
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
              <span className="flex min-w-0 items-baseline gap-2">
                <span className={cx("truncate", isOpen && "font-semibold")}>{row.name}</span>
                {row.note && <span className="hidden flex-none text-small text-slate sm:inline">{row.note}</span>}
              </span>
              <span
                aria-hidden="true"
                className="order-last col-span-3 col-start-2 sm:order-none sm:col-span-1 sm:col-start-auto"
              >
                <span
                  className="block h-2 rounded-r-[4px] sm:h-3.5"
                  style={{
                    width: `${(Math.max(row.amount, 0) / most) * 100}%`,
                    background: "var(--color-chart-single)",
                  }}
                />
              </span>
              <span className="tabular text-right font-semibold whitespace-nowrap">
                {formatMoney(cents(row.amount), currency)}
              </span>
              <span className="tabular text-right text-small text-slate">{share}</span>
            </button>
            {isOpen && (
              <div id={`${id}-${i}`} className="pb-3 pl-5">
                {details(row)}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
