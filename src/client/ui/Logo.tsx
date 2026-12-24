import { cx } from "./cx";

/** The coin dropping into the slot, with the wordmark. `short` leaves the wordmark out. */
export function Logo({ className, short = false }: { className?: string; short?: boolean }) {
  return (
    <span className={cx("flex items-center gap-2.5 sm:gap-2", className)}>
      <svg className="size-[34px] sm:size-6" viewBox="0 0 34 34" aria-hidden="true">
        <rect x="2" y="20" width="30" height="10" rx="5" className="fill-ink" />
        <circle cx="17" cy="15" r="9" className="fill-marigold stroke-coin-edge" strokeWidth="2.5" />
      </svg>
      {!short && (
        <span className="font-display text-[1.5rem] font-extrabold sm:text-[1.125rem] leading-none">allot</span>
      )}
    </span>
  );
}
