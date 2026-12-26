import type { Cents } from "../../domain/money";
import { Blank } from "./Blank";
import { CountedMoney } from "./counting";
import { cx } from "./cx";
import { useDimmed } from "./Dims";
import { slotState } from "./slotState";

interface SlotProps {
  /** The category's available amount. */
  available: Cents;
  /** The share of the category's money still available, from 0 to 1. */
  funded: number;
  /** "row" is as wide as its cell. */
  size?: "medium" | "row";
  /** Money still to be sorted out, as without a category: marigold, since a full sage slot would say all is well. */
  toSort?: boolean;
  className?: string;
}

const fillClass = {
  overspent:
    "bg-[repeating-linear-gradient(135deg,var(--color-brick)_0_6px,var(--color-brick-stripe)_6px_12px)] sm:bg-brick sm:bg-none",
  empty: "",
  low: "bg-marigold",
  toSort: "bg-marigold",
  partial: "bg-sage sm:bg-sage-deep",
  full: "bg-sage sm:bg-sage-deep",
} as const;

const amountClass = {
  overspent: "font-bold text-on-brick sm:text-negative",
  empty: "font-medium text-slate",
  low: "font-bold",
  toSort: "font-bold text-coin-text sm:text-ink",
  partial: "font-bold",
  full: "font-bold",
} as const;

/** The slot and its amount: on a phone the amount is inside the slot, and on a wider screen beside it, or alone in a narrow plan. */
const frame =
  "relative inline-flex max-w-full items-center justify-end gap-2 px-3 sm:justify-between sm:pr-2 sm:pl-0 sm:@max-[596px]/plan:pl-2 sm:@max-[380px]/plan:justify-end";
/** The recess. Round at any size: the coin and the slots are the only round things on a wider screen's ledger. */
const well =
  "absolute inset-0 overflow-hidden rounded-full shadow-well sm:relative sm:inset-auto sm:h-[9px] sm:w-14 sm:min-w-0 sm:@max-[380px]/plan:hidden";

const frameSize = (size: "medium" | "row") => (size === "row" ? "h-[30px] w-full sm:h-5" : "h-[30px] w-[200px]");

/**
 * A category's Available amount with a recessed slot that fills with what's left: marigold when that's low, else a
 * quiet sage however full it is, so the slots that need a look stand out.
 * The amount is always text, so the fill is never the only signal (technical design §14).
 */
export function Slot({ available, funded, size = "medium", toSort = false, className }: SlotProps) {
  const dimmed = useDimmed();
  const state = slotState(available, funded);
  const kind = toSort && available > 0 ? "toSort" : state.kind;
  return (
    <span className={cx(frame, frameSize(size), className)}>
      <span
        aria-hidden="true"
        className={cx(well, "transition-opacity", dimmed, kind === "overspent" ? "bg-brick-well" : "bg-well")}
      >
        <span
          className={cx(
            "absolute inset-y-0 left-0 rounded-full transition-[width,background-color] duration-450",
            fillClass[kind],
          )}
          style={{ width: `${state.fill * 100}%` }}
        />
      </span>
      <CountedMoney amount={available} scan="strong" quietCents={false} className={cx("relative", amountClass[kind])} />
      {kind === "overspent" && <span className="sr-only">, overspent</span>}
    </span>
  );
}

/** An empty slot in a table's row, while its amount loads. */
export function SlotLoading({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cx(frame, frameSize("row"), className)}>
      <span className={cx(well, "bg-well")} />
      <Blank className="w-12 max-sm:hidden" />
    </span>
  );
}
