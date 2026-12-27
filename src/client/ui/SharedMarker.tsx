import { ToggleButton } from "react-aria-components";
import { useReadOnly } from "../lib/connection";
import type { SharedState } from "../lib/sharing";
import { cx } from "./cx";
import { Check } from "./icons";

const base =
  "inline-flex flex-none cursor-default items-center gap-1 rounded-control text-small whitespace-nowrap transition-colors";

const LABELS: Record<SharedState, string> = { to_share: "Shared", on_tab: "On a tab", settled: "Settled" };

/**
 * A transaction's shared state in a row (product plan §6.2). Not shared, or shared but not on a tab, it's a toggle:
 * a dashed "Share" (in rows, only on hover or focus), then a filled wheat "Shared", the only one that
 * needs something done now. On a tab (a wheat outline: it's waiting to be settled) and Settled (plain text with a tick) can't be unticked
 * here, so they're labels.
 */
export function SharedMarker({
  state,
  onToggle,
  description,
  usual = false,
}: {
  state: SharedState | null;
  onToggle: (shared: boolean) => void;
  description: string;
  /** Whether the payee's transactions are usually shared: while this one isn't, the marker says so and always shows. */
  usual?: boolean;
}) {
  const readOnly = useReadOnly();
  const size = "h-[26px] px-2 sm:h-5 sm:px-1.5";
  if (state === "on_tab" || state === "settled") {
    return (
      <span
        title={
          state === "on_tab"
            ? "On a tab. Take it off the tab on the Settle up screen to untick it."
            : "Settled. Undo the settlement to change it."
        }
        className={cx(base, size, state === "on_tab" ? "border-[1.5px] border-wheat text-ink" : "px-0! text-slate")}
      >
        {state === "settled" && <Check className="size-3 flex-none" />}
        {LABELS[state]}
      </span>
    );
  }
  const shared = state === "to_share";
  return (
    <ToggleButton
      isSelected={shared}
      isDisabled={readOnly}
      onChange={onToggle}
      aria-label={`${usual && !shared ? "Usually shared" : "Shared"}, ${description}`}
      onClick={(e) => e.stopPropagation()}
      className={cx(
        base,
        size,
        "border-[1.5px] outline-none data-focus-visible:outline-2 data-focus-visible:outline-focus",
        shared
          ? "border-wheat bg-wheat font-semibold text-coin-text"
          : cx(
              "border-dashed text-slate",
              // Only the untouched "Share" waits for hover in a row; "Shared" always shows.
              "border-edge",
              !usual && "opacity-0 group-hover:opacity-100 data-focus-visible:opacity-100 data-hovered:opacity-100",
            ),
      )}
    >
      {shared ? (
        LABELS.to_share
      ) : usual ? (
        // The category needs the room on a narrower screen.
        <>
          <span className="tight:hidden">Usually shared</span>
          <span className="roomy:hidden">Share?</span>
        </>
      ) : (
        "Share"
      )}
    </ToggleButton>
  );
}
