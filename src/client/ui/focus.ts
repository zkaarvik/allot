/**
 * Keeps the keyboard's place when what has the focus goes away or turns off. The browser then has nothing in focus,
 * and its next Tab lands somewhere unrelated.
 */
import { useEffect, useRef } from "react";
import type { PressEvent } from "react-aria-components";

const CONTROLS = "a[href], button:enabled, input:enabled, select:enabled, textarea:enabled, [tabindex='0']";

const controlsIn = (element: HTMLElement) =>
  [...element.querySelectorAll<HTMLElement>(CONTROLS)].filter((control) => control.checkVisibility());

/** Whether something can no longer have the focus. */
const gone = (control: HTMLElement) => !control.isConnected || control.matches(":disabled");

/** Whether nothing has the focus. */
export const nothingFocused = () => document.activeElement === null || document.activeElement === document.body;

/** Whether a press left the pointer out of it: by keyboard, or by a screen reader. */
export const byKeyboard = (event: PressEvent) => event.pointerType === "keyboard" || event.pointerType === "virtual";

/**
 * A ref for what surrounds buttons that go away or turn off once they're used, such as a list. When one that has the
 * focus does, the focus goes to what's now in its place, or else to what was before it. It counts as having the focus
 * while a menu or dialog it opened does.
 */
export function keepFocus(element: HTMLElement | null) {
  if (!element) return;
  let last: HTMLElement | null = null;
  /** What came before it, in order: what's gone can't be asked where it was. */
  let before: HTMLElement[] = [];
  let frame = 0;

  /** Something else was used, so the place here no longer matters. */
  const leave = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest("[role=dialog], [role=menu]") && !element.contains(target)) last = null;
  };
  const onFocusIn = (event: FocusEvent) => {
    last = event.target as HTMLElement;
    const all = controlsIn(element);
    before = all.slice(0, Math.max(0, all.indexOf(last)));
  };
  /** Turned off, it can still have the focus until the browser draws the page again. */
  const lost = () => last !== null && gone(last) && (nothingFocused() || document.activeElement === last);
  const observer = new MutationObserver(() => {
    if (!lost()) return;
    cancelAnimationFrame(frame);
    // After whatever else would move the focus.
    frame = requestAnimationFrame(() => {
      if (!lost()) return;
      const all = controlsIn(element);
      const previous = before.findLast((control) => all.includes(control));
      const next = all[previous ? all.indexOf(previous) + 1 : 0];
      (next ?? previous)?.focus();
    });
  });

  element.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusin", leave);
  document.addEventListener("pointerdown", leave);
  // The whole page, because a dialog closing can be what leaves nothing in focus.
  observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ["disabled"] });
  return () => {
    element.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("focusin", leave);
    document.removeEventListener("pointerdown", leave);
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}

/** A ref for the button that opens a form in place. It gets the focus when the form closes, unless something else has it. */
export function useOpener(open: boolean) {
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && nothingFocused()) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return opener;
}
