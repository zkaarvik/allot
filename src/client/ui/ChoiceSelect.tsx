import { Button as AriaButton, Label, ListBox, ListBoxItem, Select, SelectValue } from "react-aria-components";
import type { ReactNode } from "react";
import { cx } from "./cx";
import { Popover } from "./Popover";
import { inputClass, labelClass, slimInputClass } from "./fieldStyles";

export interface Choice {
  id: string;
  name: string;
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
  className,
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
  className?: string;
}) {
  return (
    <Select
      isDisabled={isDisabled}
      selectedKey={value}
      onSelectionChange={(key) => onChange(String(key))}
      className={cx("flex flex-col gap-1", className)}
    >
      <Label className={cx(slim ? "sr-only" : labelClass, labelClassName)}>{label}</Label>
      <AriaButton
        className={cx(
          slim ? cx(slimInputClass, "border-transparent") : inputClass,
          "flex items-center justify-between gap-2 text-left data-disabled:opacity-50 data-focus-visible:border-ink",
        )}
      >
        <SelectValue className="truncate">{({ selectedText }) => selectedText}</SelectValue>
        <svg aria-hidden="true" viewBox="0 0 16 16" className={cx("flex-none", slim ? "size-3.5" : "size-4")}>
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
      {description && <p className="text-small text-slate">{description}</p>}
      <Popover
        offset={4}
        className="w-(--trigger-width) min-w-[260px] rounded-control bg-chalk p-1 text-ink shadow-pop outline-none"
      >
        <ListBox items={options} className="max-h-[320px] overflow-y-auto outline-none">
          {(choice) => (
            <ListBoxItem
              id={choice.id}
              textValue={choice.name}
              className="flex min-h-10 cursor-default items-center rounded-tab px-2.5 outline-none data-focused:bg-nav data-hovered:bg-nav data-selected:font-semibold"
            >
              {choice.name}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}
