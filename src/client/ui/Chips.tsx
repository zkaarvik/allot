import { Button as AriaButton, ToggleButton, type ToggleButtonProps } from "react-aria-components";
import { cx } from "./cx";

const chip =
  "inline-flex min-h-[34px] cursor-default items-center rounded-control px-3 text-[0.875rem] transition-colors";

interface CategoryChipProps {
  /** The category's name, or null when the transaction still needs one. */
  category: string | null;
  onPress?: () => void;
  className?: string;
}

/** Shows a transaction's category and opens the category picker. A missing category stands out. */
export function CategoryChip({ category, onPress, className }: CategoryChipProps) {
  return (
    <AriaButton
      onPress={onPress}
      className={cx(
        chip,
        category === null ? "bg-needs font-semibold text-needs-text" : "bg-raised text-ink data-hovered:bg-raised/70",
        className,
      )}
    >
      {category ?? "Choose a category"}
    </AriaButton>
  );
}

interface SharedToggleProps extends Omit<ToggleButtonProps, "className" | "children"> {
  /** Where the toggle sits: on the panel of transactions to approve, its dashed outline matches that panel. */
  surface?: "panel" | "approve";
  className?: string;
}

/**
 * Marks a transaction as shared with the household (product plan §6.1).
 * The label stays "Shared" in both states, so a screen reader always hears the same name plus
 * "pressed" or "not pressed". Off, a dashed outline; on, a solid wheat chip with a tick.
 */
export function SharedToggle({ surface = "panel", className, ...props }: SharedToggleProps) {
  return (
    <ToggleButton
      {...props}
      className={cx(
        chip,
        "gap-1.5 border-[1.5px] border-dashed text-slate",
        surface === "approve" ? "border-approve-edge" : "border-edge",
        "data-selected:border-solid data-selected:border-wheat data-selected:bg-wheat data-selected:font-semibold data-selected:text-coin-text",
        className,
      )}
    >
      {({ isSelected }) => (
        <>
          {isSelected && <Tick />}
          Shared
        </>
      )}
    </ToggleButton>
  );
}

function Tick() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="-ml-0.5 size-3.5 flex-none">
      <path
        d="M3 8.5 6.5 12 13 4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
