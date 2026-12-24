/** Shared items, laid out like the register's rows: one line each on a wider screen, two or three on a phone. */
import type { ReactNode } from "react";
import { dayLabel } from "../../domain/dates";
import { cents, type Cents } from "../../domain/money";
import { usualShareOf } from "../../domain/settlement";
import { useWide } from "../accounts/rows";
import type { SettleItem, SettleView } from "../lib/settle";
import { useToday } from "../lib/thisMonth";
import { clipped } from "../ui/clipped";
import { ColumnName, ColumnNames } from "../ui/ColumnName";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";
import { rowRule } from "../ui/Panel";
import { underHeader } from "../ui/StickyHeader";
import { owedFor, percentText, type Plan, planOf, shareBps } from "./shares";

/**
 * The columns: date, what, shared category, who paid, what it cost and what it does to the balance. Below `xl` the category
 * goes under what it was, and who paid is only their initial. Items to share end with a button,
 * and while there are any, the tab's items leave the same room so the columns line up.
 * These are the usual widths; ones set by dragging a column's edge come first (`lib/columnWidths.ts`, which lists
 * the same columns).
 */
const columns = {
  plain:
    "sm:grid-cols-[var(--cols-settle,92px_minmax(0,1fr)_28px_92px_92px)] roomy:grid-cols-[var(--cols-settle-wide,100px_minmax(0,1fr)_minmax(0,1.5fr)_100px_100px_124px)]",
  withButton:
    "sm:grid-cols-[var(--cols-settle,92px_minmax(0,1fr)_28px_92px_92px)_56px] roomy:grid-cols-[var(--cols-settle-wide,100px_minmax(0,1fr)_minmax(0,1.5fr)_100px_100px_124px)_56px]",
};

interface ItemListProps {
  v: SettleView;
  me: Plan;
  items: SettleItem[];
  sharedName: Map<string, string>;
  /** "approve" for items waiting to go on a tab; "plain" for the ones on it. */
  tone: "plain" | "approve";
  /** Whether to leave room for a button at the end of each row. */
  buttonRoom: boolean;
  onOpen: (item: SettleItem) => void;
  /** The button at the end of an item waiting to go on a tab. */
  action?: (item: SettleItem) => ReactNode;
}

export function ItemList({ v, me, items, sharedName, tone, buttonRoom, onOpen, action }: ItemListProps) {
  const grid = buttonRoom ? columns.withButton : columns.plain;
  const today = useToday();
  const wide = useWide();
  const rows = items.map((item) => {
    const payer = planOf(v, item.payerPlanId);
    const props: RowProps = {
      item,
      payer,
      mine: payer.id === me.id,
      date: dayLabel(item.date, today),
      what: item.description || "Shared item",
      category: item.sharedCategoryId ? (sharedName.get(item.sharedCategoryId) ?? "A shared category") : null,
      from: sourceCategory(item, sharedName),
      owed: owedFor(item, me.id),
      // The usual split goes without saying.
      split:
        shareBps(item, me.id) === usualShareOf(v.pair, me.id) ? null : `${percentText(shareBps(item, me.id))} yours`,
      action: action?.(item),
      onOpen: () => onOpen(item),
    };
    return (
      // The whole row opens the item. On a phone its button covers the row, under the one at the end.
      <li key={item.id} className={cx("relative", rowRule(tone))}>
        {wide ? <Row {...props} grid={grid} /> : <PhoneRow {...props} />}
      </li>
    );
  });
  return (
    <>
      <ColumnNames
        className={cx(
          "border-b",
          grid,
          // The names stay at the top while the tab's items scroll under them.
          tone === "plain" ? cx("sticky z-10 border-rule bg-chalk", underHeader) : "border-approve-rule",
        )}
      >
        <ColumnName resizes="settle">Date</ColumnName>
        <ColumnName resizes="settle">What</ColumnName>
        <ColumnName resizes="settle" className="tight:hidden">
          Category
        </ColumnName>
        {/* Below `xl` it's only an initial, without a name above it. */}
        <ColumnName resizes="settle" className="tight:*:hidden">
          Paid by
        </ColumnName>
        <ColumnName resizes="settle" className="text-right">
          Cost
        </ColumnName>
        <ColumnName className="text-right">Balance</ColumnName>
      </ColumnNames>
      <ul>{rows}</ul>
    </>
  );
}

/**
 * The category an item has in its payer's plan, which helps choose or check the shared one. Left out when
 * both have the same name.
 */
function sourceCategory(item: SettleItem, sharedName: Map<string, string>): string | null {
  if (!item.categoryName) return null;
  const shared = item.sharedCategoryId ? sharedName.get(item.sharedCategoryId) : undefined;
  return shared?.trim().toLowerCase() === item.categoryName.trim().toLowerCase() ? null : item.categoryName;
}

interface RowProps {
  item: SettleItem;
  payer: Plan;
  mine: boolean;
  date: string;
  what: string;
  /** The shared category's name, or null while it needs one. */
  category: string | null;
  /** The category it has in the payer's plan, when that says more than the shared one. */
  from: string | null;
  /** What it adds to what the other owes you, or takes off it. */
  owed: Cents;
  /** Your share as a percentage, when it isn't the usual one. */
  split: string | null;
  action: ReactNode;
  onOpen: () => void;
}

const opens =
  "cursor-default rounded-tab text-left outline-none after:absolute after:inset-0 after:rounded-tab focus-visible:after:outline-2 focus-visible:after:outline-focus";

/** What's missing, which is also the button that asks for it. */
function NeedsCategory({ what, onOpen }: { what: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      {...clipped()}
      aria-label={`Needs a category: ${what}`}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      className="inline-block h-6 max-w-full cursor-default truncate rounded-tab bg-needs px-2 align-middle text-small font-semibold whitespace-nowrap text-needs-text outline-none hover:underline focus-visible:outline-2 focus-visible:outline-focus"
    >
      Needs a category
    </button>
  );
}

/** Under the cost: the whole amount when only part of it is shared, and a split that isn't the usual one. */
function CostNotes({ item, split }: { item: SettleItem; split: string | null }) {
  return (
    <>
      {item.sharedAmount !== item.originalAmount && (
        <span {...clipped()} className="block truncate text-small text-slate">
          of <Money amount={cents(item.originalAmount)} />
        </span>
      )}
      {split && <span className="block truncate text-small text-slate">{split}</span>}
    </>
  );
}

/**
 * A row on a wider screen. Clicking anywhere on it opens the item; what it's called is the row's button for the
 * keyboard, and its outline goes around the row without covering the cells, which show their text when it's cut off.
 */
function Row({
  item,
  payer,
  mine,
  date,
  what,
  category,
  from,
  owed,
  split,
  action,
  onOpen,
  grid,
}: RowProps & { grid: string }) {
  return (
    <div
      onClick={onOpen}
      className={cx("-mx-2.5 grid min-h-7 items-center gap-x-2.5 rounded-tab px-2.5 hover:bg-raised/50", grid)}
    >
      <span {...clipped()} className="tabular truncate text-slate">
        {date}
      </span>
      <span className="min-w-0 tight:py-1">
        <span className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            aria-label={`Change ${what}, ${date}`}
            className={cx("min-w-0 font-medium after:pointer-events-none", opens)}
          >
            <span {...clipped()} className="block truncate">
              {what}
            </span>
          </button>
        </span>
        <span className="block text-small text-slate roomy:hidden">
          {category ?? <NeedsCategory what={what} onOpen={onOpen} />}
          {from && <> from {from}</>}
        </span>
      </span>
      <span className="flex min-w-0 items-center gap-2 tight:hidden">
        <span {...clipped()} className="min-w-0 flex-none max-w-full truncate">
          {category ?? <NeedsCategory what={what} onOpen={onOpen} />}
        </span>
        {from && (
          <span
            {...clipped(`${from} in ${mine ? "your" : `${payer.personName}'s`} plan`)}
            className="min-w-0 truncate text-small text-slate"
          >
            from {from}
          </span>
        )}
      </span>
      <span className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          title={payer.personName}
          className={cx(
            "grid size-6 sm:size-5 flex-none place-items-center rounded-full font-display text-small font-extrabold",
            mine ? "bg-marigold text-coin-text" : "bg-sage text-ink",
          )}
        >
          {payer.personName.slice(0, 1)}
        </span>
        {/* Whose account it's in, also for the odd refund: its cost has a minus. */}
        <span className="sr-only">Paid by </span>
        <span {...clipped()} className="truncate tight:sr-only">
          {mine ? "You" : payer.personName}
        </span>
      </span>
      <span className="min-w-0 text-right">
        <span {...clipped()} className="block truncate">
          <Money amount={cents(item.sharedAmount)} />
        </span>
        <CostNotes item={item} split={split} />
      </span>
      <span className="sr-only">Balance </span>
      <span {...clipped()} className="truncate text-right">
        <Money amount={owed} tone="signed" className="font-semibold" />
      </span>
      {action !== undefined && (
        <span onClick={(e) => e.stopPropagation()} className="justify-self-end">
          {action}
        </span>
      )}
    </div>
  );
}

function PhoneRow({ item, payer, mine, date, what, category, from, owed, split, action, onOpen }: RowProps) {
  return (
    <div className="flex min-h-[60px] items-center gap-2.5 py-2">
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Change ${what}, ${date}`}
          className={cx("block max-w-full font-semibold", opens)}
        >
          <span className="block truncate">{what}</span>
        </button>
        {/* Without a category, the button at the end says so. */}
        {(category || from) && (
          <p className="text-small">
            {category}
            {from && <span className="text-slate"> from {from}</span>}
          </p>
        )}
        <p className="text-small text-slate">
          {date}, {mine ? "you" : payer.personName} paid
        </p>
      </div>
      <div className="flex-none text-right">
        <span className="sr-only">Balance </span>
        <Money amount={owed} tone="signed" className="font-semibold" />
        <p className="text-small text-slate">
          Cost <Money amount={cents(item.sharedAmount)} />
        </p>
        <CostNotes item={item} split={split} />
      </div>
      {action !== undefined && <div className="relative z-1 flex-none">{action}</div>}
    </div>
  );
}
