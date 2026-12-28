/** Reconciling an account and changing many transactions at once (product plan §5.3). */
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import type { InferRequestType, InferResponseType } from "hono/client";
import { call } from "./api";
import { keyHeader, planApi, usePlanWrite } from "./plan";
import { showCleared } from "./register";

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
