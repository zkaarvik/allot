/**
 * Whether Allot can reach its server (product plan D21: offline is read-only).
 * - `offline`: the device has no connection, or the last request never got an answer.
 * - `signed_out`: the server's address answers with a redirect to Cloudflare Access's sign-in page. The
 *   app still opens, because the service worker keeps a copy of it, so it has to say so itself.
 *
 * In either state queries pause and keep showing what's saved, and changes are refused rather than
 * queued. While it can't reach the server the app keeps checking, and carries on once it answers.
 */
import { onlineManager } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { ApiError } from "./apiError";

export type Connection = "online" | "offline" | "signed_out";

const CHECK_EVERY_MS = 15_000;

const hasNetwork = () => typeof navigator === "undefined" || navigator.onLine !== false;

let current: Connection = hasNetwork() ? "online" : "offline";
const listeners = new Set<() => void>();

export const connection = () => current;

export function subscribeConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function setConnection(next: Connection) {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

export const useConnection = () => useSyncExternalStore(subscribeConnection, connection);

/** True when changes can't be saved right now, so their controls are turned off. */
export const useReadOnly = () => useConnection() !== "online";

const refusals: Record<Exclude<Connection, "online">, () => ApiError> = {
  offline: () =>
    new ApiError(0, "offline", "You're offline, so Allot can't save changes. Try again once you're connected."),
  signed_out: () =>
    new ApiError(0, "signed_out", "Your sign-in has expired, so Allot can't save changes. Sign in again first."),
};

/**
 * Changes that were sent but never answered, so they may be saved: each by its request, with the
 * Idempotency-Key it had. Sending the same one again uses that key, and the server answers with what it
 * saved the first time instead of saving it twice (technical design §8).
 */
const inDoubt = new Map<string, { key: string; since: number }>();
/** After this, the same change is more likely meant as a new one. */
const IN_DOUBT_MS = 10 * 60_000;

const KEY = "Idempotency-Key";
const MAY_BE_SAVED =
  "The connection dropped, so this may already be saved. Once you're connected, trying the same again won't save it twice.";

function doubtAbout(request: string) {
  const found = inDoubt.get(request);
  if (found && Date.now() - found.since > IN_DOUBT_MS) inDoubt.delete(request);
  return inDoubt.get(request);
}

/** A change was saved. If it wasn't one in doubt, the plan has moved on, so the same as an earlier one is a new change. */
function settled(request: string) {
  if (!inDoubt.delete(request)) inDoubt.clear();
}

/**
 * The API client's fetch. It notes whether the server answered, and refuses a change while the server
 * can't be reached, so nothing is sent later without anyone seeing it.
 */
export async function connectedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const headers = new Headers(init?.headers);
  // Only a change with a key can be sent twice safely.
  const change =
    method !== "GET" && headers.has(KEY)
      ? `${method} ${input instanceof Request ? input.url : input} ${typeof init?.body === "string" ? init.body : ""}`
      : null;
  const doubt = change === null ? undefined : doubtAbout(change);
  if (method !== "GET" && current !== "online") {
    const refusal = refusals[current]();
    void checkConnection();
    throw doubt && refusal.code === "offline" ? new ApiError(0, "offline", MAY_BE_SAVED) : refusal;
  }
  if (doubt) headers.set(KEY, doubt.key);
  const noteDoubt = () => {
    if (change !== null && !doubt) inDoubt.set(change, { key: headers.get(KEY)!, since: Date.now() });
  };
  let response: Response;
  try {
    // The API never redirects, so a redirect is Cloudflare Access asking for a sign-in. Following it
    // would fail on another origin and look like having no connection.
    response = await fetch(input, { ...init, headers, redirect: "manual" });
  } catch (error) {
    if (!init?.signal?.aborted) setConnection("offline");
    noteDoubt();
    if (change !== null) throw new ApiError(0, "network", MAY_BE_SAVED);
    throw error;
  }
  if (response.type === "opaqueredirect") {
    setConnection("signed_out");
    throw refusals.signed_out();
  }
  setConnection("online");
  // Stopped part way (a 5xx) may have saved it too. A refusal didn't, and its key does no harm.
  if (response.status >= 500) noteDoubt();
  else if (change !== null && response.ok) settled(change);
  return response;
}

/** Asks the server for something small. Any answer but a redirect to sign in means Allot is back. */
export async function checkConnection(): Promise<void> {
  if (!hasNetwork()) return setConnection("offline");
  try {
    await connectedFetch("/api/me");
  } catch {
    // connectedFetch noted why.
  }
}

/** Follows the device's connection, and tells TanStack Query when to pause and resume. */
export function watchConnection() {
  onlineManager.setEventListener((setOnline) => {
    setOnline(current === "online");
    return subscribeConnection(() => setOnline(current === "online"));
  });
  window.addEventListener("offline", () => setConnection("offline"));
  // A network isn't proof that the server answers, so ask it.
  window.addEventListener("online", () => void checkConnection());
  const checkIfAway = () => {
    if (current !== "online" && document.visibilityState === "visible") void checkConnection();
  };
  document.addEventListener("visibilitychange", checkIfAway);
  setInterval(checkIfAway, CHECK_EVERY_MS);
}
