/**
 * Shared expenses on the client (product plan §6): the household's sharing setup, and ticking lines
 * as shared or not. A tick shows its summary with Undo and refreshes the plan, like other writes.
 */
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api, call } from "./api";
import { keyHeader, planApi, retryWrite, useUndo, withKey, type Written } from "./plan";
import { changeSettled, changeStarted } from "./refreshPlan";
import { showToast } from "./toast";
import { announceChange } from "./undoKey";

export type SharedState = "to_share" | "on_tab" | "settled";

export type Sharing = InferResponseType<typeof api.sharing.$get, 200>;

export const sharingQuery = queryOptions({
  queryKey: ["sharing"] as const,
  queryFn: () => call(api.sharing.$get()),
});

/** The pair this plan shares in, or null when it doesn't share expenses (or while loading). */
export function usePlanPair(planId: string) {
  const sharing = useQuery(sharingQuery);
  return sharing.data?.pairs.find((p) => p.planAId === planId || p.planBId === planId) ?? null;
}

/** The most advanced state among a transaction's lines: settled, then on a tab, then only shared. */
export function transactionSharedState(
  lines: readonly { shared: { state: SharedState } | null }[],
): SharedState | null {
  const states = new Set(lines.flatMap((l) => (l.shared ? [l.shared.state] : [])));
  return states.has("settled")
    ? "settled"
    : states.has("on_tab")
      ? "on_tab"
      : states.has("to_share")
        ? "to_share"
        : null;
}

/**
 * Ticks lines as shared, or unticks them. `now` is for a row; `save` is for a form, which waits for it. Either shows a toast.
 * `onSaved` gets the change's activity ID once the registers are read again.
 */
export function useShareLines(planId: string) {
  const queryClient = useQueryClient();
  const undo = useUndo(planId);
  const options = {
    retry: retryWrite,
    onMutate: () => changeStarted(planId),
    onSuccess: (result: Written) => announceChange(planId, result, undo),
    onError: (error: Error) => showToast({ message: error.message, tone: "error" }),
    onSettled: (result: Written | undefined) => changeSettled(queryClient, planId, result),
  };
  const share = useMutation({
    mutationFn: ({ key, lineIds }: { key: string; lineIds: string[] }) =>
      call(planApi.shared.$post({ param: { planId }, json: { lineIds } }, keyHeader(key))),
    ...options,
  });
  const unshare = useMutation({
    mutationFn: ({ key, lineIds }: { key: string; lineIds: string[] }) =>
      call(planApi.shared.remove.$post({ param: { planId }, json: { lineIds } }, keyHeader(key))),
    ...options,
  });
  return {
    now: (lineIds: string[], shared: boolean, onSaved?: (activityId: string) => void) =>
      void (shared ? share : unshare).mutateAsync(withKey({ lineIds })).then(
        ({ activityId }) => onSaved?.(activityId),
        () => undefined, // `onError` has said it.
      ),
    save: (lineIds: string[], shared: boolean) => (shared ? share : unshare).mutateAsync(withKey({ lineIds })),
  };
}
