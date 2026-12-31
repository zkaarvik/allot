/**
 * One toast at a time, at the bottom of the screen: what just happened, with Undo when it can be
 * undone, or what went wrong. A new toast replaces the old one.
 */
import { useSyncExternalStore } from "react";

export interface Toast {
  id: number;
  message: string;
  tone: "info" | "error";
  undo?: () => void;
  /** Only for screen readers: the change can be seen on the screen. */
  quiet?: boolean;
  /** The change it's about, by its activity ID. */
  change?: string;
}

let current: Toast | null = null;
let nextId = 1;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

/** How long a toast stays: long enough to read it and reach Undo. */
const VISIBLE_MS = 8000;

function emit() {
  for (const listener of listeners) listener();
}

function put(toast: Toast) {
  current = toast;
  clearTimeout(timer);
  timer = setTimeout(dismissToast, VISIBLE_MS);
  emit();
}

export function showToast(toast: Omit<Toast, "id" | "tone"> & { tone?: Toast["tone"] }) {
  put({ id: nextId++, tone: "info", ...toast });
}

/** Shows everyone a change's quiet toast, once it turns out the change can't be seen. A newer toast is left alone. */
export function revealToast(change: string) {
  if (current?.quiet && current.change === change) put({ ...current, quiet: false });
}

export function dismissToast() {
  clearTimeout(timer);
  current = null;
  emit();
}

/** The changes still being saved, which the toast doesn't say yet. */
const saving = new Set<object>();

export function savingStarted(change: object) {
  saving.add(change);
  emit();
}

export function savingEnded(change: object) {
  if (saving.delete(change)) emit();
}

let waiting: (() => void)[] = [];

/** Does it now, or once every change being saved is. Undo waits this way, so it takes back the change just made. */
export function whenSaved(run: () => void) {
  if (saving.size === 0) run();
  else waiting.push(run);
}

/** After a change is saved and remembered: does what waited for it, one at a time, as each may save something itself. */
export function savedNow() {
  while (saving.size === 0 && waiting.length > 0) waiting.shift()!();
}

/** After a change couldn't be saved. An undo that waited was for that change, so it mustn't take back the one before. */
export function saveFailed() {
  waiting = [];
}

/** Undoes what the toast says, unless a newer change is still being saved. */
export function undoToast() {
  if (saving.size > 0 || !current?.undo) return;
  current.undo();
  dismissToast();
}

/** Keeps the toast up while the pointer or focus is on it, so Undo doesn't vanish under the cursor. */
export function holdToast(held: boolean) {
  clearTimeout(timer);
  if (!held && current) timer = setTimeout(dismissToast, VISIBLE_MS / 2);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useToast() {
  return useSyncExternalStore(subscribe, () => current);
}

/** Whether a change is being saved, so the toast's Undo has to wait. */
export function useSaving() {
  return useSyncExternalStore(subscribe, () => saving.size > 0);
}
