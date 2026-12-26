import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { cx } from "./cx";

/** How long old figures show as usual before they dim, so a quick load doesn't flicker. */
export const DIMS_AFTER_MS = 300;

const AmountsDimmed = createContext(false);

/** The look of a dimmed figure, or nothing. For what shows an amount without `Money`, such as a field. */
export const useDimmed = () => (useContext(AmountsDimmed) ? "opacity-60" : undefined);

interface DimsProps {
  /** Whether what's inside is known to be old, with new figures on the way (`useOld`). */
  old: boolean;
  /** Dims only the amounts inside, wherever they are. The names around them stay as they are. */
  amounts?: boolean;
  children: ReactNode;
}

/** Dims old figures while new ones load (product plan §3.1). Nothing moves. */
export function Dims({ old, amounts = false, children }: DimsProps) {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!old) return;
    const timer = setTimeout(() => setWaited(true), DIMS_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setWaited(false);
    };
  }, [old]);
  const dimmed = old && waited;
  if (amounts) return <AmountsDimmed value={dimmed}>{children}</AmountsDimmed>;
  return <div className={cx("transition-opacity", dimmed && "opacity-60")}>{children}</div>;
}
