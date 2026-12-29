/** What there's room for beside the open screen, now and as the window or the sidebar changes. */
import { useSyncExternalStore } from "react";
import { onSidebarChange, roomFor, sidebarNow, STRIP } from "./sidebar";

/** Tailwind's `sm`: narrower is a phone, which has no sidebar. */
const wide = () => window.matchMedia("(min-width: 40rem)").matches;
/** Tailwind's `lg`. */
const forWholeSidebar = () => window.matchMedia("(min-width: 64rem)").matches;

/** Whether there's room for the whole sidebar, and for the menu of Settings. Narrower, the sidebar is always the strip of icons. */
export const useBeside = () => useSyncExternalStore(subscribe, forWholeSidebar);

/** Whether the sidebar is the strip of icons: collapsed, or without room for more. */
export const useStrip = () => useSyncExternalStore(subscribe, () => !forWholeSidebar() || sidebarNow().collapsed);

/** The room the open screen has, its margins included. */
const roomBeside = () => window.innerWidth - (!wide() ? 0 : forWholeSidebar() ? roomFor(sidebarNow()) : STRIP);

/**
 * Where a category's details go. "side": always beside the plan, with the month's notes. "open": beside it while a
 * category is open, and the plan gives up some columns. "over": over its right side, from the window's edge.
 * "sheet": a phone, where a category's name opens them in a sheet.
 */
export type DetailsPlace = "side" | "open" | "over" | "sheet";

export const placeFor = (room: number): DetailsPlace => (room >= 940 ? "side" : room >= 700 ? "open" : "over");

export const useDetailsPlace = () =>
  useSyncExternalStore(subscribe, (): DetailsPlace => (wide() ? placeFor(roomBeside()) : "sheet"));

/** From this much room the tables show all their columns, such as a transaction's memo. */
const ROOMY = 1000;

/** Whether the open screen is roomy: what the `roomy:` and `tight:` classes go by (styles.css). */
export const isRoomy = () => roomBeside() >= ROOMY;

/** With less room than this, an account's header and a row that's changed in place don't fit on one line. */
const NARROW = 780;

/** Whether the open screen is that narrow, as a phone always is. */
export const useNarrow = () => useSyncExternalStore(subscribe, () => roomBeside() < NARROW);

/** Marks the page as roomy or not, from now on. Runs before the first render, once the sidebar has its width. */
export function watchRoom() {
  const mark = () => document.documentElement.toggleAttribute("data-roomy", isRoomy());
  mark();
  subscribe(mark);
}

function subscribe(listener: () => void) {
  const stop = onSidebarChange(listener);
  window.addEventListener("resize", listener);
  return () => {
    stop();
    window.removeEventListener("resize", listener);
  };
}
