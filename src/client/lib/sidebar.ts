/**
 * The sidebar's width, and whether it's collapsed to a strip of icons, remembered on this device. The width is a CSS
 * variable (`--sidebar`), so dragging the edge only renders what has to change its layout.
 */
import { useSyncExternalStore } from "react";

export interface Sidebar {
  /** Its width when it isn't collapsed. */
  width: number;
  collapsed: boolean;
}

export const NARROWEST = 200;
export const WIDEST = 400;
export const USUAL: Sidebar = { width: 280, collapsed: false };
/** The strip of icons. */
export const STRIP = 68;
/** Dragged narrower than this, it collapses: well past its least, so it doesn't happen by accident. */
const COLLAPSES_AT = 140;

const clamp = (width: number) => Math.round(Math.min(WIDEST, Math.max(NARROWEST, width)));

/** How much room it takes. */
export const roomFor = ({ width, collapsed }: Sidebar) => (collapsed ? STRIP : width);

/** The sidebar with its edge dragged to `x`. Collapsed, it keeps the width it had, to go back to. */
export function draggedTo(before: Sidebar, x: number): Sidebar {
  return x < COLLAPSES_AT ? { ...before, collapsed: true } : { width: clamp(x), collapsed: false };
}

/** The sidebar with its edge moved a step by an arrow key: from its least it collapses, and back out it has the width it had. */
export function stepped(before: Sidebar, step: number): Sidebar {
  if (before.collapsed) return step > 0 ? { ...before, collapsed: false } : before;
  if (step < 0 && before.width <= NARROWEST) return { ...before, collapsed: true };
  return { ...before, width: clamp(before.width + step) };
}

/** What was saved, or the usual sidebar when that isn't one. */
export function parseSidebar(saved: string | null): Sidebar {
  try {
    const value: unknown = JSON.parse(saved ?? "null");
    if (typeof value !== "object" || value === null || !("width" in value) || !("collapsed" in value)) return USUAL;
    const { width, collapsed } = value;
    if (typeof width !== "number" || !Number.isFinite(width) || typeof collapsed !== "boolean") return USUAL;
    return { width: clamp(width), collapsed };
  } catch {
    return USUAL;
  }
}

const KEY = "allot-sidebar";
const listeners = new Set<() => void>();
let now = USUAL;

/** Shows the sidebar this way, without remembering it: while its edge is dragged. */
export function showSidebar(sidebar: Sidebar) {
  now = sidebar;
  document.documentElement.style.setProperty("--sidebar", `${roomFor(sidebar)}px`);
  for (const listener of listeners) listener();
}

export function saveSidebar(sidebar: Sidebar) {
  showSidebar(sidebar);
  try {
    localStorage.setItem(KEY, JSON.stringify(sidebar));
  } catch {
    // Without storage it stays this way until the app is reloaded.
  }
}

/** Uses what's saved on this device. Runs before the first render. */
export function restoreSidebar() {
  try {
    showSidebar(parseSidebar(localStorage.getItem(KEY)));
  } catch {
    showSidebar(USUAL);
  }
}

export const sidebarNow = () => now;

export function onSidebarChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useSidebar = () => useSyncExternalStore(onSidebarChange, sidebarNow);
