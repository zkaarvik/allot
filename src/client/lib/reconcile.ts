/** Reconciling an account and changing many transactions at once (product plan §5.3). */
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import type { InferRequestType, InferResponseType } from "hono/client";
import { call } from "./api";
import { keyHeader, planApi, usePlanWrite } from "./plan";
import { newestFirst, type RegisterTransaction, showCleared } from "./register";

const reconcileApi = planApi.accounts[":accountId"].reconcile;
export type ReconcileView = InferResponseType<typeof reconcileApi.$get, 200>;
export type BulkBody = InferRequestType<typeof planApi.transactions.bulk.$post>["json"];

export const reconcileQuery = (planId: string, accountId: string) =>
  queryOptions({
    queryKey: ["plan", planId, "reconcile", accountId] as const,
    queryFn: () => call(reconcileApi.$get({ param: { planId, accountId } })),
    // A sync can bring a new bank balance at any time.
    staleTime: 0,
  });

/**
 * What the Reconcile dialog lists: the transactions that aren't cleared, and the ones marked cleared since it opened,
 * which leave the server's list. One that's in both shows as the server's list has it, such as after an undo.
 */
export function toCheckOff(listed: readonly RegisterTransaction[], marked: readonly RegisterTransaction[]) {
  const ids = new Set(listed.map((t) => t.id));
  const gone = marked.filter((t) => !ids.has(t.id)).map((t) => ({ ...t, cleared: "cleared" as const }));
  return [...listed, ...gone].sort(newestFirst);
}

export function useReconcile(planId: string, accountId: string) {
  return usePlanWrite(planId, (json: InferRequestType<typeof reconcileApi.$post>["json"], key) =>
    call(reconcileApi.$post({ param: { planId, accountId }, json }, keyHeader(key))),
  );
}

/** Changes many transactions. Marked cleared or not, they show it at once, as a single one does. */
export function useBulkEdit(planId: string) {
  const queryClient = useQueryClient();
  return usePlanWrite(
    planId,
    (json: BulkBody, key) => call(planApi.transactions.bulk.$post({ param: { planId }, json }, keyHeader(key))),
    {
      showAtOnce: ({ transactionIds, change }) =>
        change.kind === "cleared" ? showCleared(queryClient, planId, transactionIds, change.cleared) : undefined,
    },
  );
}
