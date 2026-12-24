/** Shortcuts of one key, such as A to approve. They only work while no field, list or dialog wants the key. */
import { useEffect } from "react";

const WANTS_KEYS =
  'input:not([type="checkbox"], [type="radio"]), textarea, select, [contenteditable="true"], [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [role="separator"]';

/** Whether an open dialog or menu has the keyboard, or the key was pressed in one. */
export function belongsElsewhere(target: EventTarget | null): boolean {
  if (
    target instanceof Element &&
    target.closest('[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]')
  )
    return true;
  return document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null;
}

/** The key pressed, in lower case, or null when it's typing, belongs to something else, or comes with Ctrl, Cmd, Alt or Shift. */
export function shortcutKey(event: KeyboardEvent): string | null {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
    return null;
  if (event.target instanceof Element && event.target.closest(WANTS_KEYS)) return null;
  if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return null;
  return event.key.toLowerCase();
}

/** Calls `onKey` for each shortcut key while `enabled`; it answers whether it used the key. */
export function useShortcuts(enabled: boolean, onKey: (key: string, event: KeyboardEvent) => boolean) {
  // Without dependencies, so `onKey` always sees what's on the screen now.
  useEffect(() => {
    if (!enabled) return;
    const listen = (event: KeyboardEvent) => {
      const key = shortcutKey(event);
      // Kept from the field a shortcut may just have opened.
      if (key !== null && onKey(key, event)) event.preventDefault();
    };
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  });
}
