import { Button as AriaButton } from "react-aria-components";
import { cx } from "./cx";

/** The "…" that opens a menu of what else can be done, as an ActionMenu's trigger. `label` says to what. */
export function MoreButton({
  label,
  isDisabled = false,
  className,
}: {
  label: string;
  isDisabled?: boolean;
  className?: string;
}) {
  return (
    <AriaButton
      aria-label={label}
      isDisabled={isDisabled}
      className={cx(
        "grid size-11 flex-none place-items-center rounded-tab outline-none data-disabled:opacity-50 data-focus-visible:outline-2 data-focus-visible:outline-focus data-hovered:bg-ink/5 sm:size-7",
        className,
      )}
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="currentColor">
        <circle cx="3" cy="8" r="1.5" />
        <circle cx="8" cy="8" r="1.5" />
        <circle cx="13" cy="8" r="1.5" />
      </svg>
    </AriaButton>
  );
}
