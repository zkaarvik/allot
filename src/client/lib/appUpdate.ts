/**
 * The service worker, which keeps a copy of the app on the device, and new versions of it. A new
 * version waits until someone chooses to reload, so a half-typed change is never lost.
 */
import { useSyncExternalStore } from "react";
import { registerSW } from "virtual:pwa-register";

const CHECK_EVERY_MS = 60 * 60 * 1000;
const RELOAD_ANYWAY_MS = 5000;

let ready = false;
let activate: (() => Promise<void>) | undefined;
const listeners = new Set<() => void>();

export function watchForUpdates() {
  activate = registerSW({
    onNeedRefresh() {
      ready = true;
      for (const listener of listeners) listener();
    },
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      // An installed app can stay open for days, so look for a new version when it comes back into view.
      let last = Date.now();
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible" || Date.now() - last < CHECK_EVERY_MS) return;
        last = Date.now();
        registration.update().catch(() => undefined);
      });
    },
  });
}

export const useUpdateReady = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => ready,
  );

/**
 * Switches to the new version, which reloads the page once it has taken over. A page that no service worker
 * serves, as after a forced refresh, is never told that it has, so the page reloads by itself after a while.
 */
export function reloadToUpdate() {
  void activate?.();
  setTimeout(() => location.reload(), RELOAD_ANYWAY_MS);
}
