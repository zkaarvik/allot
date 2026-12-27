import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * How far from the bottom of a phone's screen the toast has to be to sit over the end of the open sheet: above its
 * buttons, and the keyboard. Null without a sheet, or when there's room for the toast above it. `toaster` is what the
 * toast is in, with the space around it.
 */
export function useOverSheet(toaster: RefObject<HTMLElement | null>, showing: boolean) {
  const [bottom, setBottom] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!showing) return;
    const sizes = new ResizeObserver(() => measure());
    const watched = new Set<Element>();
    const measure = () => {
      // One can be open over another, such as the categories over a transaction. The newest is last.
      const screen = [...document.querySelectorAll<HTMLElement>(".app-dialog")].at(-1);
      const sheet = screen?.firstElementChild;
      const toast = toaster.current?.lastElementChild;
      const footer = sheet?.querySelector<HTMLElement>(".sheet-footer");
      const now = [screen, sheet, footer, toast].filter((e) => e instanceof HTMLElement);
      for (const element of watched) {
        if (now.some((e) => e === element)) continue;
        sizes.unobserve(element);
        watched.delete(element);
      }
      for (const element of now) {
        if (watched.has(element)) continue;
        sizes.observe(element);
        watched.add(element);
      }

      if (!screen || !(sheet instanceof HTMLElement) || !(toast instanceof HTMLElement)) return setBottom(null);
      // Offsets, as they're where the sheet will be once it has slid in.
      const space = parseFloat(getComputedStyle(toaster.current!).paddingTop);
      if (space + toast.offsetHeight <= sheet.offsetTop) return setBottom(null);
      const under = screen.clientHeight - sheet.offsetTop - sheet.offsetHeight;
      setBottom(under + (footer?.offsetHeight ?? parseFloat(getComputedStyle(sheet).paddingBottom)));
    };
    measure();
    // Sheets open and close, and their buttons come and go, while the toast is up.
    const changes = new MutationObserver(measure);
    changes.observe(document.body, { childList: true, subtree: true });
    return () => {
      changes.disconnect();
      sizes.disconnect();
    };
  }, [toaster, showing]);
  return showing ? bottom : null;
}
