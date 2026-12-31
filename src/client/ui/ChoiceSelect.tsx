import { Button as AriaButton, Label, ListBox, ListBoxItem, Select, SelectValue } from "react-aria-components";
import type { ReactNode } from "react";
import { cx } from "./cx";
import { Popover } from "./Popover";
import { compactInputClass, inputClass, itemClass, labelClass, popoverClass, slimInputClass } from "./fieldStyles";
import { ArrowDown } from "./icons";

export interface Choice {
  id: string;
  name: string;
  /** Said quietly after the name in the list, such as "Tracking". */
  note?: string | undefined;
}

/** A choice from a list, such as a currency or a time zone. Typing a name's first letters jumps to it. */
export function ChoiceSelect({
  label,
  labelClassName,
  value,
  onChange,
  options,
  isDisabled,
  description,
  slim,
  compact,
  placeholder,
  className,
  "aria-label": ariaLabel,
}: {
  label: ReactNode;
  /** To hide the label where a column heading names the field. */
  labelClassName?: string;
  value: string;
  onChange: (id: string) => void;
  options: Choice[];
  isDisabled?: boolean;
  /** A line under the field, such as why it can't change. */
  description?: string | undefined;
  /** Small and without a visible label, for a row of filters whose choices explain themselves. */
  slim?: boolean;
  /** The smaller size without a visible label, for a row whose column names the field. */
  compact?: boolean;
  /** What it says while nothing is chosen. */
  placeholder?: string;
  className?: string;
  /** Read by screen readers in place of the label, when the label alone doesn't say which one it is. */
  "aria-label"?: string;
}) {
  return (
    <Select
      isDisabled={isDisabled}
      selectedKey={options.some((o) => o.id === value) ? value : null}
      onSelectionChange={(key) => key !== null && onChange(String(key))}
      className={cx("flex min-w-0 flex-col gap-1", className)}
    >
      <Label className={cx(slim || compact ? "sr-only" : labelClass, labelClassName)}>
        {/* In the label, because the field is named by its label: an aria-label on the button is ignored. */}
        {ariaLabel ? (
          <span className="relative">
            <span aria-hidden>{label}</span>
            <span className="sr-only">{ariaLabel}</span>
          </span>
        ) : (
          label
        )}
      </Label>
      <AriaButton
        className={cx(
          slim ? cx(slimInputClass, "border-transparent") : compact ? compactInputClass : inputClass,
          "flex items-center justify-between gap-2 text-left data-disabled:opacity-50 data-focus-visible:border-ink",
        )}
      >
        <SelectValue className="truncate data-placeholder:text-slate">
          {({ isPlaceholder, selectedText }) => (isPlaceholder ? placeholder : selectedText)}
        </SelectValue>
        <ArrowDown className={cx("flex-none", slim ? "size-3.5" : "size-4")} />
      </AriaButton>
      {description && <p className="text-small text-slate">{description}</p>}
      <Popover offset={4} className={cx(popoverClass, "min-w-[260px]!")}>
        {/* A flat list: React Aria's ListBoxSection crashes React 19.3's development render logging. */}
        <ListBox items={options} className="max-h-[320px] overflow-y-auto outline-none">
          {(choice) => (
            <ListBoxItem id={choice.id} textValue={choice.name} className={cx(itemClass, "justify-between gap-3")}>
              {choice.name}
              {choice.note && <span className="flex-none text-small font-normal text-slate">{choice.note}</span>}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}
