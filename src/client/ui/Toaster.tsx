import { dismissToast, holdToast, undoToast, useSaving, useToast } from "../lib/toast";
import { Button } from "./Button";
import { cx } from "./cx";
import { Cross } from "./icons";

/**
 * Shows the current toast at the bottom of the screen, above a phone's tab bar and its coin. On a phone it goes to the
 * top while a dialog fills the screen or a rule is offered, as their buttons are at the bottom. The live region is
 * always present, so screen readers announce each new message.
 */
export function Toaster() {
  const toast = useToast();
  const saving = useSaving();
  return (
    <div
      role="status"
      aria-live="polite"
      className={cx(
        "pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center p-4 pb-[max(1rem,env(safe-area-inset-bottom))] max-sm:pb-[calc(5.25rem+env(safe-area-inset-bottom))]",
        // Above the register's bar for selected transactions.
        "sm:[body:has(.bulk-bar)_&]:pb-24",
        "max-sm:[body:has(.app-dialog)_&]:top-0 max-sm:[body:has(.app-dialog)_&]:bottom-auto max-sm:[body:has(.app-dialog)_&]:pt-[max(1rem,env(safe-area-inset-top))]",
        "max-sm:[body:has(.rule-offer)_&]:top-0 max-sm:[body:has(.rule-offer)_&]:bottom-auto max-sm:[body:has(.rule-offer)_&]:pt-[max(1rem,env(safe-area-inset-top))]",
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
          <p className="min-w-0 py-1.5">{toast.message}</p>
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
