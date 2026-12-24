import type { ReactNode } from "react";
import { Checkbox as AriaCheckbox } from "react-aria-components";
import { cx } from "./cx";

/** A tick box with its label beside it, and an optional line of explanation under the label. */
export function Checkbox({
  isSelected,
  onChange,
  isDisabled,
  children,
  description,
  className,
}: {
  isSelected: boolean;
  onChange: (selected: boolean) => void;
  isDisabled?: boolean;
  children: ReactNode;
  description?: ReactNode;
  className?: string;
}) {
  return (
    <AriaCheckbox
      isSelected={isSelected}
      onChange={onChange}
      isDisabled={isDisabled}
      className={cx("group flex items-start gap-2.5 data-disabled:opacity-50", className)}
    >
      <span
        aria-hidden="true"
        className="mt-0.5 grid size-5 flex-none place-items-center rounded-[5px] border-2 border-ink bg-raised group-data-selected:bg-ink group-data-focus-visible:outline-2 group-data-focus-visible:outline-offset-2 group-data-focus-visible:outline-focus"
      >
        <svg viewBox="0 0 16 16" className="size-3.5 text-on-ink opacity-0 group-data-selected:opacity-100">
          <path
            d="M3.5 8.5l3 3 6-7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span>
        {children}
        {description && <span className="block text-small text-slate">{description}</span>}
      </span>
    </AriaCheckbox>
  );
}
