/**
 * The keys a phone's number pad leaves out, just above it while an Assigned amount is typed: add to the amount or
 * take off it, go to the next category, and save.
 */
import { type ReactNode, type RefObject, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Cents } from "../../domain/money";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";

interface AssignKeysProps {
  field: RefObject<HTMLInputElement | null>;
  /** What the sum typed comes to, or null when it isn't a sum. */
  result: Cents | null;
  onSign: (sign: "+" | "-") => void;
  onNext: () => void;
  onSave: () => void;
}

const HEIGHT = 56;

/** How much of the bottom of the page the keyboard covers. */
function useKeyboardHeight() {
  const measure = () => {
    const view = window.visualViewport;
    return view ? Math.max(0, window.innerHeight - view.height - view.offsetTop) : 0;
  };
  const [height, setHeight] = useState(measure);
  useEffect(() => {
    const view = window.visualViewport;
    const update = () => setHeight(measure());
    view?.addEventListener("resize", update);
    view?.addEventListener("scroll", update);
    return () => {
      view?.removeEventListener("resize", update);
      view?.removeEventListener("scroll", update);
    };
  }, []);
  return height;
}

export function AssignKeys({ field, result, onSign, onNext, onSave }: AssignKeysProps) {
  const keyboard = useKeyboardHeight();
  // The browser keeps the field above the keyboard, but doesn't know about these keys.
  useEffect(() => {
    const bottom = field.current?.getBoundingClientRect().bottom ?? 0;
    const hidden = bottom - (window.innerHeight - keyboard - HEIGHT - 40);
    if (hidden > 0) window.scrollBy({ top: hidden, behavior: "smooth" });
  }, [keyboard, field]);

  return createPortal(
    <div
      role="group"
      aria-label="Amount keys"
      // A press here leaves the field focused, so the keyboard stays up.
      onMouseDown={(e) => e.preventDefault()}
      // `amount-keys` has no style of its own: the tabs go while they're here (PhoneNav), or the coin would show above them.
      className={cx(
        "amount-keys fixed inset-x-0 z-40 flex items-center gap-2 max-[22.5rem]:flex-wrap max-[22.5rem]:gap-y-0 max-[22.5rem]:py-1.5 border-t border-rule border-b-chalk bg-chalk px-3",
        keyboard === 0 && "pb-[env(safe-area-inset-bottom)]",
      )}
      // The border carries the bar's colour on behind the keyboard, which is see-through on an iPhone (Surface has the same).
      style={{ bottom: 0, minHeight: HEIGHT + keyboard, borderBottomWidth: keyboard }}
    >
      <PadKey label="Add to the amount" onPress={() => onSign("+")} className="w-12 text-title">
        +
      </PadKey>
      <PadKey label="Take off the amount" onPress={() => onSign("-")} className="w-12 text-title">
        −
      </PadKey>
      {/* On the narrowest phones, a line of its own above the keys. */}
      <span
        aria-live="polite"
        className="max-[22.5rem]:-order-1 max-[22.5rem]:basis-full max-[22.5rem]:empty:hidden min-w-0 flex-1 truncate text-center font-display text-subtitle font-bold"
      >
        {result !== null && (
          <>
            = <Money amount={result} />
          </>
        )}
      </span>
      <PadKey onPress={onNext} className="px-4 max-[22.5rem]:ml-auto">
        Next
      </PadKey>
      <PadKey onPress={onSave} className="bg-ink! px-4 text-on-ink">
        Save
      </PadKey>
    </div>,
    document.body,
  );
}

function PadKey({
  label,
  onPress,
  className,
  children,
}: {
  label?: string;
  onPress: () => void;
  className: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      onClick={onPress}
      className={cx(
        "grid h-11 flex-none cursor-default place-items-center rounded-control bg-nav font-bold active:scale-[0.96]",
        className,
      )}
    >
      {children}
    </button>
  );
}
