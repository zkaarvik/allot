/**
 * Undo with Ctrl-Z, or Cmd-Z on a Mac: steps back through the changes made here since the app was opened, newest
 * first, in the plan that's open. Changes by someone else, or by a bank, aren't among them.
 */
import { useEffect } from "react";
import { bigChange } from "../../domain/activity";
import { belongsElsewhere } from "./shortcuts";
import { showToast, whenSaved } from "./toast";

/** More than anyone steps back through. */
const KEPT = 200;

/** Each plan's changes that can be undone, newest last. A file's import in several parts is one, with several ids. */
const changes = new Map<string, string[][]>();

/** Remembers a change, so Ctrl-Z can undo it. */
export function rememberChange(planId: string, activityIds: string[]) {
  changes.set(planId, [...(changes.get(planId) ?? []), activityIds].slice(-KEPT));
}

/** Forgets a change that has been undone, here or from its message or the activity list, or that can't be any more. */
export function forgetChange(planId: string, activityId: string) {
  const left = (changes.get(planId) ?? [])
    .map((ids) => ids.filter((id) => id !== activityId))
    .filter((ids) => ids.length > 0);
  changes.set(planId, left);
}

export const lastChange = (planId: string): string[] | undefined => changes.get(planId)?.at(-1);

/** Whether this device has a mouse, and so a keyboard to undo with. A phone or tablet shows Undo on the screen instead. */
export const hasKeyboard = () => window.matchMedia("(hover: hover) and (pointer: fine)").matches;

export interface ChangeMade {
  activityId: string;
  summary: string;
  action: string;
  undoable: boolean;
}

/**
 * After a change: remembers it for Ctrl-Z and says it. With a keyboard, an everyday change shows on the screen
 * itself, so only screen readers are told; a big one, such as a delete, has a message with Undo.
 */
export function announceChange(planId: string, made: ChangeMade, undo: (activityId: string) => void) {
  if (made.undoable) rememberChange(planId, [made.activityId]);
  showToast({
    message: made.summary,
    quiet: bigChange(made.action) === null && hasKeyboard(),
    ...(made.undoable ? { undo: () => undo(made.activityId) } : {}),
  });
}

/** The field that has been typed in since it got the focus. Its own Ctrl-Z undoes the typing. */
let typedIn: EventTarget | null = null;

const isField = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.matches('textarea, input:not([type="checkbox"], [type="radio"], [type="button"])'));

export function useUndoKey(planId: string, undo: (activityId: string) => void) {
  // Without dependencies, so it always undoes with what's on the screen now.
  useEffect(() => {
    const step = () => {
      const ids = lastChange(planId);
      if (ids) for (const id of [...ids].reverse()) undo(id);
      else showToast({ message: "Nothing left to undo. Older changes are in Activity." });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "z" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey)
        return;
      if (event.defaultPrevented || event.isComposing || belongsElsewhere(event.target)) return;
      if (isField(event.target) && typedIn === event.target) return;
      event.preventDefault();
      // Holding the keys down doesn't run through everything.
      if (!event.repeat) whenSaved(step);
    };
    const onInput = (event: Event) => {
      typedIn = event.target;
    };
    const onFocus = () => {
      typedIn = null;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("input", onInput, true);
    window.addEventListener("focusin", onFocus);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("input", onInput, true);
      window.removeEventListener("focusin", onFocus);
    };
  });
}

/** The keys as this computer names them. */
export const undoKeys = () => (/Mac|iPhone|iPad/.test(navigator.platform) ? ["⌘", "Z"] : ["Ctrl", "Z"]);
