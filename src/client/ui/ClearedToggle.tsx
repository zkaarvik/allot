import { ToggleButton } from "react-aria-components";
import { useReadOnly } from "../lib/connection";
import { cx } from "./cx";

interface ClearedToggleProps {
  cleared: "uncleared" | "cleared" | "reconciled";
  onChange?: (cleared: boolean) => void;
  /** What the transaction is, for the accessible name: "Cleared: Costco, Dec 9". */
  description?: string;
  className?: string;
}

const size = "grid size-[22px] sm:size-4 place-items-center rounded-full";

/**
 * Whether the bank has cleared a transaction. Nearly every row is cleared, so that's only a grey tick, and
 * not cleared is the one that stands out: an empty ring. Pressing it switches between the two. Reconciled
 * is two grey ticks; pressing it makes it not cleared.
 */
export function ClearedToggle({ cleared, onChange, description, className }: ClearedToggleProps) {
  const readOnly = useReadOnly();
  const reconciled = cleared === "reconciled";
  const label = reconciled ? "Reconciled" : "Cleared";
  return (
    <ToggleButton
      isSelected={cleared !== "uncleared"}
      onChange={onChange}
      isDisabled={readOnly}
      aria-label={description ? `${label}: ${description}` : label}
      className={cx(
        "group inline-grid size-9 sm:size-7 cursor-default place-items-center rounded-full outline-none",
        "data-focus-visible:outline-2 data-focus-visible:-outline-offset-2 data-focus-visible:outline-focus",
        className,
      )}
    >
      {({ isSelected }) => (
        <span
          title={isSelected ? label : "Not cleared"}
          className={cx(
            size,
            "transition-colors",
            isSelected
              ? "text-slate group-data-hovered:bg-nav group-data-hovered:text-ink"
              : "border-2 border-slate text-transparent group-data-hovered:text-slate",
          )}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className={isSelected ? "size-4 sm:size-3" : "size-3 sm:size-2.5"}
          >
            <path
              d={reconciled ? "M1 8.5 4 11.5 9.5 5M7.5 11.5 8 12 14.5 5" : "M3 8.5 6.5 12 13 4.5"}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      )}
    </ToggleButton>
  );
}
