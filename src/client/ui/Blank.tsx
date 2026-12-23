import { cx } from "./cx";

/** Stands in for a figure that's loading. It sits in the line the figure will, so nothing moves when it arrives. Its width is the caller's. */
export function Blank({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cx("inline-block h-[0.75em] rounded-tab bg-well", className)} />;
}
