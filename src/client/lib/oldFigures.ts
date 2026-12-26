/**
 * Which figures are known to be old, so they're dimmed while new ones load (technical design §14). Query marks
 * everything a change may touch as out of date, also on the screen it was made on, where the new amounts already
 * show. So this notes what was out of date while it wasn't on the screen.
 */
import { type Query, type QueryClient, type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { monthsChanging } from "./refreshPlan";

const old = new WeakSet<Query>();

/** Follows what goes out of date. Before saved data is put back, since that's out of date from the start. */
export function watchOldFigures(queryClient: QueryClient): () => void {
  return queryClient.getQueryCache().subscribe((event) => {
    const query = event.query as Query;
    if (event.type === "updated" && event.action.type === "success") {
      // An amount shown before the server has answered (`manual`) leaves the rest as old as it was.
      if (!event.action.manual) old.delete(query);
      return;
    }
    if (query.isActive() || !query.state.isInvalidated) return;
    // One still being read when its screen closed has what was changed there. If that fails, it's old after all.
    if ((event.type === "updated" && event.action.type === "invalidate") || query.state.fetchStatus === "idle")
      old.add(query);
  });
}

/** Notes a change to one month before it's saved: the plan's other months are old from now on. */
export function otherMonthsOld(queryClient: QueryClient, planId: string, changed: readonly string[]) {
  for (const query of queryClient.getQueryCache().findAll({ queryKey: ["plan", planId, "month"] }))
    if (!query.isActive() && !changed.includes(String(query.queryKey[3]))) old.add(query);
}

/** Whether a query's figures are old, with new ones on the way. Not when it can't load, as offline or after an error. */
export function isOld(queryClient: QueryClient, queryKey: QueryKey): boolean {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (!query || query.state.data === undefined || !old.has(query)) return false;
  if (query.state.fetchStatus === "fetching") return true;
  // Opened before the change is saved: it's read again right after.
  return query.queryKey[2] === "month" && query.state.fetchStatus === "idle" && monthsChanging(String(queryKey[1]));
}

/** `isOld` for what's on the screen. With the query's result, also while it shows another search's or range's figures. */
export function useOld(queryKey: QueryKey, result?: { isPlaceholderData: boolean }): boolean {
  const queryClient = useQueryClient();
  const subscribe = useCallback(
    (onChange: () => void) => queryClient.getQueryCache().subscribe(onChange),
    [queryClient],
  );
  const known = useSyncExternalStore(subscribe, () => isOld(queryClient, queryKey));
  return known || (result?.isPlaceholderData ?? false);
}
