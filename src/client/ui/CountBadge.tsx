import { cx } from "./cx";

interface CountBadgeProps {
  count: number;
  /** What the count counts, singular and plural: ["transaction to approve", "transactions to approve"]. */
  noun: readonly [singular: string, plural: string];
  /** Quiet for one part of a total that's shown in full marigold nearby. */
  tone?: "strong" | "quiet";
  className?: string;
}

/** A marigold coin with a count, such as transactions to approve in an account. Shows nothing at zero. */
export function CountBadge({ count, noun, tone = "strong", className }: CountBadgeProps) {
  if (count <= 0) return null;
  return (
    <span
      className={cx(
        "tabular inline-grid h-6 min-w-6 place-items-center rounded-round px-1.5 text-small",
        tone === "quiet" ? "bg-approve-rule font-bold text-ink" : "bg-marigold font-extrabold text-coin-text",
        className,
      )}
    >
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">
        {count} {count === 1 ? noun[0] : noun[1]}
      </span>
    </span>
  );
}
