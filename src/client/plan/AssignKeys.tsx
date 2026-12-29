/**
 * The keys a phone's number pad leaves out, just above it while an Assigned amount is typed: add to the amount or
 * take off it, go to the next category, and save. The money waiting for a job is between them, because an iPhone moves
 * the top of the screen, with the plan's bar, out of sight to make room for its keyboard. Once an amount is typed, it's
 * what saving that will leave.
 */
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Cents } from "../../domain/money";
import { coinWords } from "../ui/Coin";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";

/** The plan's money waiting for a job, and whether nothing has happened in the plan yet. */
export interface WaitingMoney {
  amount: Cents;
  empty: boolean;
}

interface AssignKeysProps {
  field: RefObject<HTMLInputElement | null>;
  waiting: WaitingMoney;
  /** What will be left waiting for a job once the amount typed is saved, or null when nothing would change. */
  left: Cents | null;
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

export function AssignKeys({ field, waiting, left, result, onSign, onNext, onSave }: AssignKeysProps) {
  const keyboard = useKeyboardHeight();
  const bar = useRef<HTMLDivElement>(null);
  // The browser keeps the field above the keyboard, but doesn't know about these keys.
  useEffect(() => {
    const bottom = field.current?.getBoundingClientRect().bottom ?? 0;
    const hidden = bottom - (window.innerHeight - (bar.current?.offsetHeight ?? 0) - 40);
    if (hidden > 0) window.scrollBy({ top: hidden, behavior: "smooth" });
  }, [keyboard, field]);

  return createPortal(
    <div
      ref={bar}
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
      <div className="flex min-w-0 flex-1 flex-col items-center text-center max-[22.5rem]:-order-1 max-[22.5rem]:basis-full max-[22.5rem]:flex-row max-[22.5rem]:items-baseline max-[22.5rem]:justify-center max-[22.5rem]:gap-x-3">
        <span
          aria-live="polite"
          className="max-w-full truncate font-display text-subtitle font-bold empty:hidden max-[22.5rem]:flex-none"
        >
          {result !== null && (
            <>
              = <Money amount={result} />
            </>
          )}
        </span>
        <span
          className={cx(
            "flex max-w-full justify-center gap-x-1 text-[0.75rem] leading-tight",
            // Under a sum there's one line, which leaves the word out if a very long amount needs the room.
            result === null
              ? "flex-col max-[22.5rem]:flex-row max-[22.5rem]:items-baseline"
              : "h-[1.25em] flex-wrap overflow-hidden",
          )}
        >
          {/* Doesn't count to a new value: after Next, it would start from before the amount just saved. */}
          <Money
            amount={left ?? waiting.amount}
            tone="balance"
            className={result === null ? "font-display text-subtitle font-extrabold" : "font-bold"}
          />
          <span className="whitespace-nowrap text-slate">
            {result !== null ? "left" : left !== null ? "will be left" : coinWords(waiting.amount, waiting.empty)}
          </span>
        </span>
      </div>
      <PadKey onPress={onNext} className="px-3 max-[22.5rem]:ml-auto">
        Next
      </PadKey>
      <PadKey onPress={onSave} className="bg-ink! px-3 text-on-ink">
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
