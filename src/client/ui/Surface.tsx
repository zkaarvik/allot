import type { ReactNode } from "react";
import {
  Button as AriaButton,
  Dialog,
  Heading,
  Modal,
  ModalOverlay,
  type ModalOverlayProps,
} from "react-aria-components";
import { cx } from "./cx";
import { Cross } from "./icons";

/** Picks what gets the focus when a dialog closes, or `null` for what opened it. */
export type RestoreFocus = NonNullable<ModalOverlayProps["restoreFocus"]>;

interface SurfaceProps {
  /** Left out inside a DialogTrigger, which opens and closes it. */
  open?: { is: boolean; onClose: () => void };
  /** Its widest on a wider screen. */
  width?: string;
  /** On a phone, as tall as the screen allows whatever is in it, so a list being searched doesn't change its height. */
  tall?: boolean;
  /** For a dialog that can remove what opened it. Otherwise that gets the focus back. */
  restoreFocus?: RestoreFocus;
  "aria-label"?: string;
  children: ReactNode | ((close: () => void) => ReactNode);
}

/**
 * What every dialog sits in, on React Aria: focus stays inside, and Escape or a press outside closes it. On a wider
 * screen it's near the top. On a phone it's a sheet from the bottom, in reach of a thumb, which stops above the
 * keyboard: its content scrolls, and its `sheetFooter` stays in view. The sheet's colour carries on behind the
 * keyboard, because an iPhone's is see-through with space around it, and the page would show there.
 */
export function Surface({
  open,
  width = "max-w-[440px]",
  tall = false,
  restoreFocus,
  children,
  ...props
}: SurfaceProps) {
  return (
    <ModalOverlay
      {...(open && { isOpen: open.is, onOpenChange: (is: boolean) => !is && open.onClose() })}
      {...(restoreFocus && { restoreFocus })}
      isDismissable
      // `app-dialog` has no style of its own: the toast moves out of the way when there is one (Toaster).
      className={cx(
        "app-dialog fixed inset-0 z-40 flex justify-center bg-night/45",
        "max-sm:[--keyboard:max(0px,calc(100dvh-var(--visual-viewport-height)))] max-sm:items-end max-sm:pb-(--keyboard)",
        "max-sm:bg-linear-to-b max-sm:from-chalk max-sm:to-chalk max-sm:bg-bottom max-sm:bg-no-repeat max-sm:bg-size-[100%_var(--keyboard)] max-sm:data-entering:animate-[darken_200ms_ease-out]",
        "sm:items-start sm:overflow-y-auto sm:p-8 sm:data-entering:animate-[rise_160ms_var(--ease-settle)]",
      )}
    >
      <Modal
        className={cx(
          "w-full bg-chalk p-5 text-ink shadow-pop outline-none sm:mt-[6vh] sm:rounded-panel",
          "max-sm:max-h-[calc(var(--visual-viewport-height)-max(12px,env(safe-area-inset-top)))] max-sm:scroll-pb-24 max-sm:overflow-x-hidden max-sm:overflow-y-auto max-sm:overscroll-contain max-sm:rounded-t-panel max-sm:pt-3.5 max-sm:pb-(--sheet-end) max-sm:[--sheet-end:max(0.75rem,calc(max(1.25rem,env(safe-area-inset-bottom))-var(--keyboard)))] max-sm:data-entering:animate-[sheet_240ms_var(--ease-settle)]",
          // Its shadow and edge only show above it, or they'd draw a line where the keyboard's part starts.
          "max-sm:[clip-path:inset(-60px_0_0)]",
          tall && "max-sm:h-full",
          width,
        )}
      >
        {/* In a tall sheet the footer is at the end of the sheet, however little is above it. */}
        <Dialog {...props} className={cx("outline-none", tall && "max-sm:flex max-sm:min-h-full max-sm:flex-col")}>
          {typeof children === "function" ? ({ close }) => children(close) : children}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/**
 * A form's buttons, which on a phone stay at the bottom of the sheet, over its padding, while the rest scrolls under
 * them. `sheet-footer` has no style of its own: the toast keeps above it (useOverSheet).
 */
export const sheetFooter =
  "sheet-footer max-sm:sticky max-sm:-bottom-(--sheet-end) max-sm:z-10 max-sm:-mx-5 max-sm:-mb-(--sheet-end) max-sm:border-t max-sm:border-rule max-sm:bg-chalk max-sm:px-5 max-sm:pt-3 max-sm:pb-(--sheet-end)";

/** A dialog's name, with a way to close it on a phone, where a tall sheet leaves little outside it to press. */
export function SurfaceTitle({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx("flex items-start justify-between gap-2", className)}>
      <Heading slot="title" className="min-w-0 font-display text-title font-bold break-words max-sm:py-2.5">
        {children}
      </Heading>
      <SheetClose />
    </div>
  );
}

export function SheetClose() {
  return (
    <AriaButton
      slot="close"
      aria-label="Close"
      className="-mr-2.5 grid size-11 flex-none place-items-center rounded-full text-slate outline-none data-focus-visible:outline-2 data-focus-visible:outline-focus data-pressed:bg-nav sm:hidden"
    >
      <Cross className="size-4" />
    </AriaButton>
  );
}
