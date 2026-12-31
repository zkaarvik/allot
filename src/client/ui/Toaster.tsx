import { type CSSProperties, useRef } from "react";
import { dismissToast, holdToast, undoToast, useSaving, useToast } from "../lib/toast";
import { Button } from "./Button";
import { cx } from "./cx";
import { Cross } from "./icons";
import { UnbrokenAmounts } from "./UnbrokenAmounts";
import { useOverSheet } from "./useOverSheet";

/**
 * Shows the current toast at the bottom of the screen, above a phone's tab bar and its coin. While a phone has a sheet
 * open, it goes to the top, clear of its buttons. When the sheet reaches that far,
 * it goes above the sheet's buttons instead, so it never covers the sheet's title. The live region is always present, so
 * screen readers announce each new message.
 */
export function Toaster() {
  const toast = useToast();
  const saving = useSaving();
  const toaster = useRef<HTMLDivElement>(null);
  const overSheet = useOverSheet(toaster, toast !== null && !toast.quiet);
  return (
    <div
      ref={toaster}
      role="status"
      // React Aria turns off everything outside an open dialog but this. Without it, a press on Undo goes to what's
      // behind.
      data-react-aria-top-layer
      data-over-sheet={overSheet === null ? undefined : true}
      style={overSheet === null ? undefined : ({ "--over-sheet": `${overSheet}px` } as CSSProperties)}
      aria-live="polite"
      className={cx(
        "pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center p-4 pb-[max(1rem,env(safe-area-inset-bottom))] max-sm:pb-[calc(5.25rem+env(safe-area-inset-bottom))]",
        // Above the register's bar for selected transactions.
        "sm:[body:has(.bulk-bar)_&]:pb-24",
        // A margin, not padding: Safari colours the strip behind an iPhone's clock from what's fixed at the very top. With
        // this there, a toast shown as a sheet closes would leave the strip as dark as the sheet's backdrop.
        "max-sm:[body:has(.app-dialog)_&]:top-0 max-sm:[body:has(.app-dialog)_&]:bottom-auto max-sm:[body:has(.app-dialog)_&]:mt-[max(1rem,env(safe-area-inset-top))] max-sm:[body:has(.app-dialog)_&]:pt-0",
        "max-sm:[body:has(.app-dialog)_&[data-over-sheet]]:top-auto max-sm:[body:has(.app-dialog)_&[data-over-sheet]]:bottom-(--over-sheet) max-sm:[body:has(.app-dialog)_&[data-over-sheet]]:pb-3",
      )}
    >
      {toast?.quiet && (
        <p key={toast.id} className="sr-only">
          {toast.message}
        </p>
      )}
      {toast && !toast.quiet && (
        <div
          key={toast.id}
          onPointerEnter={() => holdToast(true)}
          onPointerLeave={() => holdToast(false)}
          onFocus={() => holdToast(true)}
          onBlur={() => holdToast(false)}
          className={cx(
            "pointer-events-auto flex max-w-[560px] animate-[rise_200ms_var(--ease-settle)] items-center gap-3 rounded-control py-2 pr-2 pl-4 text-body shadow-pop",
            toast.tone === "error" ? "bg-brick text-on-brick" : "bg-night text-on-night",
          )}
        >
          <p className="min-w-0 py-1.5">
            <UnbrokenAmounts text={toast.message} />
          </p>
          {toast.undo && (
            <Button variant="coin" size="small" isDisabled={saving} onPress={undoToast}>
              Undo
            </Button>
          )}
          <Button
            variant="quiet"
            size="small"
            aria-label="Close the message"
            onPress={dismissToast}
            className="text-current! data-hovered:bg-on-night/15"
          >
            <Cross className="size-4" />
          </Button>
        </div>
      )}
    </div>
  );
}
