import { type ComponentProps, createContext, useContext, useEffect, useState } from "react";
import { type Cents, cents } from "../../domain/money";
import { countedAt } from "./countedAt";
import { Money } from "./Money";

/**
 * What the amounts inside belong to, such as one plan's month. An amount counts to a new value only while this stays
 * the same, so opening another month shows its amounts at once. Null, outside any scope, never counts.
 */
export const CountingScope = createContext<string | null>(null);

/**
 * An amount on its way to its new value, so money that moves is seen moving (product plan §3.1). Only for show: whatever
 * depends on the amount uses the amount itself. `still` shows the new value at once.
 */
export function useCounted(amount: Cents, still = false): Cents {
  const scope = useContext(CountingScope);
  const [run, setRun] = useState({ scope, from: amount, to: amount });
  const [shown, setShown] = useState(amount);

  // Compared while rendering, so an amount that doesn't count never shows its old value first.
  if (run.scope !== scope || run.to !== amount || (still && shown !== amount)) {
    const jumps =
      still ||
      scope === null ||
      run.scope !== scope ||
      document.hidden ||
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    setRun({ scope, from: jumps ? amount : shown, to: amount });
    if (jumps) setShown(amount);
  }

  useEffect(() => {
    if (run.from === run.to) return;
    let start: number | null = null;
    let frame = requestAnimationFrame(function step(now) {
      start ??= now;
      const next = countedAt(run.from, run.to, now - start);
      setShown(cents(next));
      if (next !== run.to) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [run]);

  return shown;
}

/** An amount that counts to its new value when money moves. */
export function CountedMoney({
  amount,
  still,
  ...props
}: ComponentProps<typeof Money> & { still?: boolean | undefined }) {
  return <Money amount={useCounted(amount, still)} {...props} />;
}
