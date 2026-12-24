/**
 * Reading from YNAB and updating carry on while someone uses other screens of Allot (technical design §10.2).
 * This is what those screens need to know of it.
 */
import { useEffect } from "react";
import { keep, kept } from "../lib/kept";

const controllers = new Map<string, AbortController>();

/** Starts a piece of work, in place of the one with the same key. */
export function startWork(key: string): AbortSignal {
  stopWork(key);
  const controller = new AbortController();
  controllers.set(key, controller);
  return controller.signal;
}
export const stopWork = (key: string) => controllers.get(key)?.abort();

const watchedKey = (planId: string) => `${planId}/ynab-watched`;
export const newsKey = (planId: string) => `${planId}/ynab-news`;

/** Whether the import page is open, going by the address: its screen stays a moment after someone leaves it. */
export function useWatching(planId: string, open: boolean) {
  useEffect(() => {
    keep(watchedKey(planId), false, open);
    if (open) keep(newsKey(planId), false, false);
  }, [planId, open]);
}

export const isWatching = (planId: string) => kept(watchedKey(planId), false);

/** Work stopped or needs the person, which other screens then say until the import page is opened. */
export function tellNews(planId: string) {
  if (!isWatching(planId)) keep(newsKey(planId), false, true);
}
