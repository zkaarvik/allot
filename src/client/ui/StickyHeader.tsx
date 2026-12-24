import { type ReactNode, useRef } from "react";
import { cx } from "./cx";
import { useScrolledPast } from "./useScrolledPast";

/** How tall the row that stays at the top is, which a list's column names stay under (`underHeader`). */
export const HEADER_HEIGHT = 48;

/** Where column names stop when a StickyHeader is above them. */
export const underHeader = "top-[calc(var(--status-bar,env(safe-area-inset-top))+48px)]";

/** The size of a screen's name, in a StickyHeader or on its own. */
export const headingClass = "min-w-0 font-display text-[1.5rem] font-bold break-words sm:text-hero";

/** The row with a screen's name where it isn't in a StickyHeader: on a wider screen, as tall and in the same place, so names don't move from screen to screen. */
export const titleRowClass = "sm:-my-1.5 sm:flex sm:min-h-12 sm:items-center";

/**
 * What a screen is about, such as an account with its balances, or who owes whom: `children` is one row that
 * stays at the top as the screen scrolls, and `line` is smaller text that scrolls away under it. Rendered once
 * its content has loaded, so it watches the scrolling from then.
 */
export function StickyHeader({ label, line, children }: { label: string; line: ReactNode; children: ReactNode }) {
  const start = useRef<HTMLSpanElement>(null);
  const stuck = useScrolledPast(start, HEADER_HEIGHT);
  return (
    // No box of its own, so the row that stays at the top does so for the whole screen, not just this section.
    <section aria-label={label} data-account-bar className="contents">
      <div
        className={cx(
          "sticky top-[var(--status-bar,env(safe-area-inset-top))] z-20 -my-1.5 flex min-h-12 items-center justify-between gap-x-6 border-b bg-mist transition-colors",
          // Covers the strip under a phone's own status bar, where rows would otherwise show above this one.
          stuck
            ? "border-edge before:absolute before:inset-x-0 before:bottom-full before:h-[env(safe-area-inset-top)] before:bg-mist"
            : "border-transparent",
        )}
      >
        {children}
      </div>
      <div className="relative -mt-1.5 flex flex-wrap gap-x-2.5 text-small text-slate">
        {/* Where this line starts, less the offline strip or status bar that the row above stops under. */}
        <span
          ref={start}
          aria-hidden="true"
          className="pointer-events-none absolute top-[calc(-1*var(--status-bar,env(safe-area-inset-top)))] h-px w-px"
        />
        {line}
      </div>
    </section>
  );
}
