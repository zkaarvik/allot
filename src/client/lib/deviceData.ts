/**
 * Removes what Allot keeps in this browser: the data saved for offline, an import's data, a remembered YNAB
 * token, and layout choices. The service worker's copy of the app stays: it holds none of the budget.
 */
import { clear, del } from "idb-keyval";
import { useSyncExternalStore } from "react";
import { forgetPlaces } from "./lastPlace";
import { SAVED_DATA_KEY, stopSavingData } from "./savedData";

let removed = false;
const listeners = new Set<() => void>();
let otherTabs: BroadcastChannel | undefined;

function show() {
  removed = true;
  for (const listener of listeners) listener();
}

/** Another tab removed the data: this one must not save its own again. */
export function watchDataRemoved() {
  otherTabs = new BroadcastChannel("allot-data-removed");
  otherTabs.onmessage = () => {
    stopSavingData(true);
    sessionStorage.clear();
    // A tab saves its last place and the plan data by itself, so it may have done so as the message came. Only
    // these are removed: a tab that slept may hear of it much later.
    forgetPlaces();
    show();
    void del(SAVED_DATA_KEY).catch(() => undefined);
  };
}

/** Throws when the browser refuses. Everything of Allot's is in one store, so all of it goes. */
export async function removeDeviceData() {
  stopSavingData(true);
  try {
    await clear();
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    stopSavingData(false);
    throw new Error(
      "This browser wouldn't remove the data. Clear the data for Allot's address in the browser's own settings.",
    );
  }
  otherTabs?.postMessage("removed");
  show();
}

export const useDataRemoved = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => removed,
  );
