/**
 * Undo with Ctrl-Z, or Cmd-Z on a Mac: steps back through the changes made here since the app was opened, newest
 * first, in the plan that's open. Changes by someone else, or by a bank, aren't among them. Ctrl-Shift-Z, or Ctrl-Y,
 * makes the ones undone again, until there's a new change.
 */
import { useEffect } from "react";
import { bigChange } from "../../domain/activity";
import { rememberSettlement } from "./settlementUndo";
import { belongsElsewhere } from "./shortcuts";
import { showToast, whenSaved } from "./toast";

/** More than anyone steps back through. */
const KEPT = 200;

/** Each plan's changes that can be undone, newest last. A file's import in several parts is one, with several ids. */
const changes = new Map<string, string[][]>();

/** Each plan's changes that have been undone and can be made again, the last one undone last. */
const undone = new Map<string, string[][]>();

/** The changes with several ids, by each of them: they're undone one by one, but redone together. */
const parts = new Map<string, string[]>();

type Changes = typeof changes;

function add(to: Changes, planId: string, activityId: string) {
  const all = to.get(planId) ?? [];
  const whole = parts.get(activityId) ?? [activityId];
  const last = all.at(-1) ?? [];
  // Another part of the one there already, in the order they were made.
  if (last.some((id) => whole.includes(id)))
    to.set(planId, [...all.slice(0, -1), whole.filter((id) => id === activityId || last.includes(id))]);
  else to.set(planId, [...all, [activityId]].slice(-KEPT));
}

function remove(from: Changes, planId: string, activityId: string) {
  const left = (from.get(planId) ?? [])
    .map((ids) => ids.filter((id) => id !== activityId))
    .filter((ids) => ids.length > 0);
  from.set(planId, left);
}

/** Remembers a new change, so Ctrl-Z can undo it. Those undone before it can't be made again on top of it. */
export function rememberChange(planId: string, activityIds: string[]) {
  if (activityIds.length > 1) for (const id of activityIds) parts.set(id, activityIds);
  changes.set(planId, [...(changes.get(planId) ?? []), activityIds].slice(-KEPT));
  undone.delete(planId);
}

/** After a change has been undone, here or from its message or the activity list. */
export function changeUndone(planId: string, activityId: string) {
  remove(changes, planId, activityId);
  add(undone, planId, activityId);
}

/** After an undone change has been made again. */
export function changeRedone(planId: string, activityId: string) {
  remove(undone, planId, activityId);
  add(changes, planId, activityId);
}

/** Forgets a change that can't be undone any more. */
export const forgetChange = (planId: string, activityId: string) => remove(changes, planId, activityId);

/** Forgets an undone change that can't be made again. */
export const forgetUndone = (planId: string, activityId: string) => remove(undone, planId, activityId);

export const lastChange = (planId: string): string[] | undefined => changes.get(planId)?.at(-1);
export const lastUndone = (planId: string): string[] | undefined => undone.get(planId)?.at(-1);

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
  rememberSettlement(made);
  if (made.undoable) rememberChange(planId, [made.activityId]);
  else undone.delete(planId);
  showToast({
    message: made.summary,
    change: made.activityId,
    quiet: bigChange(made.action) === null && hasKeyboard(),
    ...(made.undoable ? { undo: () => undo(made.activityId) } : {}),
  });
}

/** The field that has been typed in since it got the focus. Its own Ctrl-Z and Ctrl-Shift-Z are for the typing. */
let typedIn: EventTarget | null = null;

const isField = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.matches('textarea, input:not([type="checkbox"], [type="radio"], [type="button"])'));

const onMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** What the keys pressed ask for. Ctrl-Y is Windows' other redo; on a Mac it isn't one. */
export function undoOrRedo(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
  mac: boolean,
): "undo" | "redo" | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  return key === "y" && !mac && event.ctrlKey && !event.shiftKey ? "redo" : null;
}

export function useUndoKey(planId: string, undo: (activityId: string) => void, redo: (activityIds: string[]) => void) {
  // Without dependencies, so it always undoes with what's on the screen now.
  useEffect(() => {
    const redoStep = () => {
      const ids = lastUndone(planId);
      if (ids) redo(ids);
      else showToast({ message: "Nothing to redo." });
    };
    const undoStep = () => {
      const ids = lastChange(planId);
      if (ids) for (const id of [...ids].reverse()) undo(id);
      else showToast({ message: "Nothing left to undo. Older changes are in Activity." });
    };
    const onKey = (event: KeyboardEvent) => {
      const asked = undoOrRedo(event, onMac());
      if (!asked) return;
      if (event.defaultPrevented || event.isComposing || belongsElsewhere(event.target)) return;
      if (isField(event.target) && typedIn === event.target) return;
      event.preventDefault();
      // Holding the keys down doesn't run through everything.
      if (!event.repeat) whenSaved(asked === "undo" ? undoStep : redoStep);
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
export const undoKeys = () => (onMac() ? ["⌘", "Z"] : ["Ctrl", "Z"]);
export const redoKeys = () => (onMac() ? ["⇧", "⌘", "Z"] : ["Ctrl", "Shift", "Z"]);
