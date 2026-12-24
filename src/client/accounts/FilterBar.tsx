/**
 * The register's search and filters (product plan §5.3): the search and the shared states always show;
 * categories, accounts, dates, amounts and status are behind the Filters button.
 */
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button as AriaButton, Input, Label, SearchField, TextField } from "react-aria-components";
import { parseAmount } from "../../domain/amountInput";
import { amountText, cents } from "../../domain/money";
import { NEEDS_CATEGORY, SEARCH_MAX } from "../../domain/registerSearch";
import type { AccountSummary } from "../lib/plan";
import { useCurrency } from "../lib/planSettings";
import type { CategoryGroup } from "../lib/register";
import { panelFilterCount, type RegisterFilters } from "../lib/registerFilters";
import { RANGE_LABELS, rangeDates } from "../lib/reports";
import { Button } from "../ui/Button";
import { ChoiceSelect } from "../ui/ChoiceSelect";
import { cx } from "../ui/cx";
import { MultiPicker } from "../ui/MultiPicker";
import { inputClass, labelClass } from "../ui/fieldStyles";
import { DateField } from "./fields";
import { useWide } from "./rows";

/** How long after the last letter the search runs. */
const TYPING_PAUSE_MS = 500;
/** One letter matches nearly everything, and a search reads the whole plan: fewer than this wait for Enter. */
const TYPED_AT_LEAST = 2;

interface FilterBarProps {
  accountId: string | undefined;
  accounts: AccountSummary[];
  groups: CategoryGroup[];
  today: string;
  /** Whether the plan shares with another, so transactions have a shared state. */
  sharing: boolean;
  filters: RegisterFilters;
  /** Says whether the change was made; it's held back while a row has changes that aren't saved. */
  onChange: (change: RegisterFilters) => boolean;
  /** The main button for the transactions, at the end of the row. */
  action?: ReactNode;
}

export function FilterBar({ accountId, accounts, groups, today, sharing, filters, onChange, action }: FilterBarProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const count = panelFilterCount(filters, accountId);
  return (
    <search aria-label="Transactions" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <SearchBox value={filters.q ?? ""} onSearch={(q) => onChange({ q: q || undefined })} />
        <Button
          className="sm:text-small"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onPress={() => setOpen(!open)}
        >
          {count > 0 ? `Filters (${count})` : "Filters"}
        </Button>
        {sharing && <SharedChoices value={filters.shared} onChange={(shared) => onChange({ shared })} />}
        {action && <div className="ml-auto flex-none">{action}</div>}
      </div>
      {open && (
        <div
          id={panelId}
          role="group"
          aria-label="Filters"
          className="grid grid-cols-2 items-start gap-3 sm:flex sm:flex-wrap"
        >
          <MultiPicker
            label="Categories"
            all="All categories"
            className="sm:w-[190px]"
            options={[
              { id: NEEDS_CATEGORY, name: "Needs a category" },
              ...groups.flatMap((g) =>
                g.categories.map((c) => ({
                  id: c.id,
                  name: c.name,
                  note: c.hidden || g.hidden ? `${g.name}, hidden` : g.name,
                })),
              ),
            ]}
            value={filters.categories ?? []}
            onChange={(categories) => onChange({ categories: categories.length > 0 ? categories : undefined })}
          />
          {!accountId && (
            <MultiPicker
              label="Accounts"
              all="All accounts"
              className="sm:w-[190px]"
              options={accounts.map((a) => ({
                id: a.id,
                name: a.name,
                note: a.closed ? "closed" : a.onBudget ? undefined : "tracking",
              }))}
              value={filters.accounts ?? []}
              onChange={(chosen) => onChange({ accounts: chosen.length > 0 ? chosen : undefined })}
            />
          )}
          <StatusChoice value={filters.status} onChange={(status) => onChange({ status })} />
          <DateChoice filters={filters} today={today} onChange={onChange} />
          <AmountLimit label="Smallest amount" value={filters.min} onChange={(min) => onChange({ min })} />
          <AmountLimit label="Largest amount" value={filters.max} onChange={(max) => onChange({ max })} />
        </div>
      )}
    </search>
  );
}

/** The search runs once typing pauses, from the second letter on, or at once with Enter. Escape empties it. */
function SearchBox({ value, onSearch }: { value: string; onSearch: (search: string) => boolean }) {
  const wide = useWide();
  const [text, setText] = useState(value);
  // What was searched for last from here. The address saying anything else means it changed some other
  // way (cleared, or the back button), and the field follows it.
  const [sent, setSent] = useState(value);
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (value !== sent) {
      setSent(value);
      setText(value);
    }
  }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const search = (typed: string) => {
    clearTimeout(timer.current);
    const next = typed.trim();
    if (next === sent) return;
    if (onSearch(next)) setSent(next);
    else setText(sent);
  };
  return (
    <SearchField
      aria-label="Search the transactions"
      value={text}
      maxLength={SEARCH_MAX}
      onChange={(next) => {
        setText(next);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => search(next.trim().length < TYPED_AT_LEAST ? "" : next), TYPING_PAUSE_MS);
      }}
      onSubmit={search}
      className="group relative min-w-0 flex-1 sm:max-w-[380px] sm:min-w-[160px]"
    >
      <Input
        placeholder={wide ? "Search payee, category, memo, amount" : "Search transactions"}
        autoComplete="off"
        className={cx(inputClass, "pr-11 sm:h-8 sm:text-small [&::-webkit-search-cancel-button]:hidden")}
      />
      <AriaButton
        aria-label="Empty the search"
        className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-control text-slate outline-none group-data-empty:hidden"
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4">
          <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </AriaButton>
    </SearchField>
  );
}

/**
 * Shows only transactions in one shared state, to find what's been ticked but not added to a tab (product plan §6.2).
 * That choice is "Not on a tab", where a row says "Shared": the ones on a tab are shared too.
 */
function SharedChoices({
  value,
  onChange,
}: {
  value: RegisterFilters["shared"];
  onChange: (value: RegisterFilters["shared"]) => void;
}) {
  const choices: [RegisterFilters["shared"], string][] = [
    [undefined, "All"],
    ["to_share", "Not on a tab"],
    ["on_tab", "On a tab"],
    ["settled", "Settled"],
  ];
  return (
    <div role="group" aria-label="Show shared" className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-small text-slate sm:tight:hidden">Shared:</span>
      {choices.map(([id, label]) => (
        <button
          key={label}
          type="button"
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          className={cx(
            "h-7 cursor-default rounded-control px-2.5 text-small outline-none focus-visible:outline-2 focus-visible:outline-focus max-sm:h-10 max-sm:px-3",
            value === id ? "bg-nav font-semibold text-ink" : "text-slate hover:bg-raised hover:text-ink",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

const STATUSES: { id: NonNullable<RegisterFilters["status"]>; name: string }[] = [
  { id: "uncleared", name: "Not cleared" },
  { id: "cleared", name: "Cleared" },
  { id: "reconciled", name: "Reconciled" },
  { id: "pending", name: "Pending" },
];

function StatusChoice({
  value,
  onChange,
}: {
  value: RegisterFilters["status"];
  onChange: (value: RegisterFilters["status"]) => void;
}) {
  return (
    <ChoiceSelect
      label="Status"
      value={value ?? "any"}
      onChange={(id) => onChange(STATUSES.find((s) => s.id === id)?.id)}
      options={[{ id: "any", name: "Any status" }, ...STATUSES]}
      className="min-w-0 sm:w-[160px]"
    />
  );
}

const RANGES = (Object.keys(RANGE_LABELS) as (keyof typeof RANGE_LABELS)[]).filter((id) => id !== "all");

function DateChoice({
  filters,
  today,
  onChange,
}: {
  filters: RegisterFilters;
  today: string;
  onChange: FilterBarProps["onChange"];
}) {
  const dates = filters.range
    ? rangeDates({ range: filters.range, from: filters.from, to: filters.to }, today, null)
    : null;
  return (
    <>
      <ChoiceSelect
        label="Dates"
        value={filters.range ?? "any"}
        onChange={(id) => {
          const range = RANGES.find((r) => r === id);
          // Custom starts from the dates shown until now.
          const start =
            range === "custom"
              ? (dates ?? rangeDates({ range: "12-months" }, today, null))
              : { from: undefined, to: undefined };
          onChange({ range, ...start });
        }}
        options={[{ id: "any", name: "Any date" }, ...RANGES.map((id) => ({ id, name: RANGE_LABELS[id] }))]}
        className="min-w-0 sm:w-[170px]"
      />
      {filters.range === "custom" && dates && (
        <>
          <DateField label="From" value={filters.from ?? dates.from} onChange={(from) => from && onChange({ from })} />
          <DateField label="To" value={filters.to ?? dates.to} onChange={(to) => to && onChange({ to })} />
        </>
      )}
    </>
  );
}

/** One end of the amounts to show. It applies on leaving the field or pressing Enter. */
function AmountLimit({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => boolean;
}) {
  const currency = useCurrency();
  const shown = value === undefined ? "" : amountText(cents(value), currency);
  const [text, setText] = useState(shown);
  const [seen, setSeen] = useState(shown);
  const [unreadable, setUnreadable] = useState(false);
  if (shown !== seen) {
    setSeen(shown);
    setText(shown);
    setUnreadable(false);
  }
  const apply = () => {
    if (text === shown) return setUnreadable(false);
    const amount = text.trim() === "" ? undefined : parseAmount(text, cents(0), currency);
    if (amount === null) return setUnreadable(true);
    setUnreadable(false);
    const next = amount === undefined ? undefined : Math.abs(amount);
    setText(next === value || !onChange(next) ? shown : next === undefined ? "" : amountText(cents(next), currency));
  };
  return (
    <TextField
      value={text}
      onChange={setText}
      onBlur={apply}
      isInvalid={unreadable}
      className="flex min-w-0 flex-col gap-1 sm:w-[130px]"
    >
      <Label className={labelClass}>{label}</Label>
      <Input
        inputMode="decimal"
        autoComplete="off"
        placeholder="Any"
        onKeyDown={(e) => {
          if (e.key === "Enter") apply();
        }}
        className={cx(inputClass, "tabular text-right")}
      />
      {unreadable && (
        <p role="alert" className="text-small text-negative">
          Type an amount such as {amountText(cents(1250), currency)}.
        </p>
      )}
    </TextField>
  );
}
