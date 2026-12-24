import { Button as AriaButton, Label, ListBox, ListBoxItem, Select, SelectValue } from "react-aria-components";
import type { AccountKind } from "../../db/schema";
import { cx } from "../ui/cx";
import { inputClass, labelClass } from "../ui/fieldStyles";
import { Popover } from "../ui/Popover";

export interface KindOption {
  id: AccountKind;
  name: string;
  /** A budget kind; the others are tracking accounts. */
  budget: boolean;
  /** Balances are money owed, so they're negative. */
  owed: boolean;
}

/** Account kinds as people say them, budget kinds first (product plan §4.1). */
export const accountKindOptions: KindOption[] = [
  { id: "chequing", name: "Chequing", budget: true, owed: false },
  { id: "savings", name: "Savings", budget: true, owed: false },
  { id: "cash", name: "Cash", budget: true, owed: false },
  { id: "credit_card", name: "Credit card", budget: true, owed: true },
  { id: "line_of_credit", name: "Line of credit", budget: false, owed: true },
  { id: "investment", name: "Investment (RRSP, TFSA, FHSA and others)", budget: false, owed: false },
  { id: "mortgage", name: "Mortgage", budget: false, owed: true },
  { id: "loan", name: "Loan", budget: false, owed: true },
  { id: "other_asset", name: "Other asset", budget: false, owed: false },
  { id: "other_liability", name: "Other debt", budget: false, owed: true },
];

/** A choice of account kind. `options` defaults to every kind. */
export function KindSelect({
  label,
  value,
  onChange,
  options = accountKindOptions,
  hideLabel = false,
  isDisabled,
  className,
}: {
  label: string;
  value: AccountKind;
  onChange: (kind: AccountKind) => void;
  options?: KindOption[];
  hideLabel?: boolean;
  isDisabled?: boolean;
  className?: string;
}) {
  return (
    <Select
      isDisabled={isDisabled}
      selectedKey={value}
      onSelectionChange={(key) => onChange(key as AccountKind)}
      className={cx("flex flex-col gap-1", className)}
    >
      <Label className={hideLabel ? "sr-only" : labelClass}>{label}</Label>
      <AriaButton
        className={cx(
          inputClass,
          "flex items-center justify-between gap-2 text-left data-disabled:opacity-50 data-focus-visible:border-ink",
        )}
      >
        <SelectValue className="truncate">{({ selectedText }) => selectedText || "Choose a type"}</SelectValue>
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 flex-none">
          <path
            d="M4 6l4 4 4-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </AriaButton>
      <Popover
        offset={4}
        className="w-(--trigger-width) min-w-[260px] rounded-control bg-chalk p-1 text-ink shadow-pop outline-none"
      >
        {/* A flat list: React Aria's ListBoxSection crashes React 19.3's development render logging. */}
        <ListBox items={options} className="max-h-[320px] overflow-y-auto outline-none">
          {(k) => (
            <ListBoxItem
              id={k.id}
              textValue={k.name}
              className="flex min-h-10 cursor-default items-center justify-between gap-3 rounded-tab px-2.5 outline-none data-focused:bg-nav data-hovered:bg-nav data-selected:font-semibold"
            >
              {k.name}
              {!k.budget && <span className="flex-none text-small font-normal text-slate">Tracking</span>}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}
