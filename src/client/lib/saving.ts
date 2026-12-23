/**
 * Watches the changes to a plan being saved. Until one is, the toast and Ctrl-Z still know only the change before,
 * so Undo waits: otherwise it would take back something other than what was just done.
 */
import type { MutationCacheConfig } from "@tanstack/react-query";
import { retryWrite } from "./plan";
import { savedNow, saveFailed, savingEnded, savingStarted } from "./toast";

/** Runs around every mutation. Only a plan's changes retry as writes do; syncing a bank, say, doesn't hold Undo up. */
export const watchSaving: MutationCacheConfig = {
  onMutate: (_variables, mutation) => {
    if (mutation.options.retry === retryWrite) savingStarted(mutation);
  },
  // Before the change's own message, and before the plan is read again.
  onSuccess: (_data, _variables, _result, mutation) => savingEnded(mutation),
  onError: (_error, _variables, _result, mutation) => {
    if (mutation.options.retry === retryWrite) saveFailed();
    savingEnded(mutation);
  },
  // After the change's own `onSuccess`, which remembers it.
  onSettled: () => savedNow(),
};
