/**
 * State that outlives the screen it's on, for work that carries on while someone looks at another one. It's kept
 * in memory until Allot is closed or loaded again.
 */
import { useCallback, useSyncExternalStore } from "react";

type Next<T> = T | ((before: T) => T);

const values = new Map<string, unknown>();
const listeners = new Set<() => void>();
const listen = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function kept<T>(key: string, initial: T): T {
  return values.has(key) ? (values.get(key) as T) : initial;
}

export function keep<T>(key: string, initial: T, next: Next<T>) {
  values.set(key, typeof next === "function" ? (next as (before: T) => T)(kept(key, initial)) : next);
  for (const listener of listeners) listener();
}

/** Like `useState`, but by key: every screen with the key has the same value. `initial` has to stay the same object. */
export function useKept<T>(key: string, initial: T): [T, (next: Next<T>) => void] {
  const value = useSyncExternalStore(listen, () => kept(key, initial));
  const set = useCallback((next: Next<T>) => keep(key, initial, next), [key, initial]);
  return [value, set];
}
