/**
 * Server data for approving (product plan §5.2): what waits in one account or all of them, and the
 * writes that approve, make a transfer, join two that are the same, and dismiss the note about removed pending transactions. Each
 * write takes its transactions off the list at once and puts them back if it fails.
 */
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { call } from "./api";
import {
  type AccountSummary,
  keyHeader,
  type Keyed,
  planApi,
  planKeys,
  retryWrite,
  useUndo,
  withKey,
  type Written,
} from "./plan";
import { changeSettled, changeStarted } from "./refreshPlan";
import { showToast } from "./toast";
import { announceChange } from "./undoKey";

export type ApprovalsView = InferResponseType<typeof planApi.approvals.$get, 200>;
export type ApprovalItem = ApprovalsView["transactions"][number];
export type VanishedItem = ApprovalsView["vanished"][number];

/** The most transactions one approval sends (`APPROVE_LIMIT` on the server). */
export const APPROVE_LIMIT = 100;

export const approvalKeys = {
  /** Under the plan's key, so a write's refresh of the plan refreshes these too. */
  all: (planId: string) => ["plan", planId, "approvals"] as const,
  approvals: (planId: string, accountId: string | undefined) =>
    ["plan", planId, "approvals", accountId ?? "all"] as const,
};

export const approvalsQuery = (planId: string, accountId: string | undefined) =>
  queryOptions({
    queryKey: approvalKeys.approvals(planId, accountId),
    queryFn: () => call(planApi.approvals.$get({ param: { planId }, query: accountId ? { accountId } : {} })),
  });

/** Whether a transaction can be approved as it is, or with its suggested category. */
export function isReady(t: ApprovalItem): boolean {
  if (!t.needsCategory) return true;
  return t.lines.length === 1 && t.suggestedCategoryId !== null;
}

/** The ones "Approve 2 transactions" approves. One that may already be here waits for a person: approving it would count it twice. */
export const readyToApprove = (items: ApprovalItem[]) => items.filter((t) => isReady(t) && !t.suggestedSame);

/** The category to approve a transaction with: its suggested one, when it still needs a category. */
export function categoryFor(t: ApprovalItem): string | null {
  return t.needsCategory && t.lines.length === 1 ? t.suggestedCategoryId : null;
}

export function useApprovalWrites(planId: string) {
  const queryClient = useQueryClient();
  const undo = useUndo(planId);

  /** Takes transactions off every approval list and out of the accounts' counts, until the server answers. */
  async function hide(ids: readonly string[], counted: boolean) {
    changeStarted(planId);
    const gone = new Set(ids);
    await queryClient.cancelQueries({ queryKey: approvalKeys.all(planId) });
    await queryClient.cancelQueries({ queryKey: planKeys.accounts(planId) });
    const previous = [
      ...queryClient.getQueriesData({ queryKey: approvalKeys.all(planId) }),
      ...queryClient.getQueriesData({ queryKey: planKeys.accounts(planId) }),
    ];
    // A transaction can be in two lists (its account's and All accounts), so count each one once.
    const accountOf = new Map<string, string>();
    queryClient.setQueriesData<ApprovalsView>({ queryKey: approvalKeys.all(planId) }, (view) => {
      if (!view) return view;
      for (const t of view.transactions) if (gone.has(t.id)) accountOf.set(t.id, t.accountId);
      const left = view.transactions.filter((t) => !gone.has(t.id));
      return {
        ...view,
        total: view.total - (view.transactions.length - left.length),
        transactions: left,
        vanished: view.vanished.filter((v) => !gone.has(v.id)),
      };
    });
    if (counted) {
      const perAccount = new Map<string, number>();
      for (const accountId of accountOf.values()) perAccount.set(accountId, 1 + (perAccount.get(accountId) ?? 0));
      queryClient.setQueryData<{ accounts: AccountSummary[] }>(
        planKeys.accounts(planId),
        (data) =>
          data && {
            ...data,
            accounts: data.accounts.map((a) => ({
              ...a,
              toApprove: Math.max(0, a.toApprove - (perAccount.get(a.id) ?? 0)),
            })),
          },
      );
    }
    return { previous };
  }

  const options = {
    retry: retryWrite,
    onError: (error: Error, _vars: unknown, context: { previous: [readonly unknown[], unknown][] } | undefined) => {
      for (const [key, data] of context?.previous ?? []) queryClient.setQueryData(key, data);
      showToast({ message: error.message, tone: "error" });
    },
    onSuccess: (result: Written) => announceChange(planId, result, undo),
    onSettled: (result: Written | undefined) => changeSettled(queryClient, planId, result),
  };

  const approve = useMutation({
    mutationFn: ({ key, items }: Keyed<{ items: { transactionId: string; categoryId?: string | null }[] }>) =>
      call(planApi.approvals.$post({ param: { planId }, json: { items } }, keyHeader(key))),
    onMutate: ({ items }) =>
      hide(
        items.map((i) => i.transactionId),
        true,
      ),
    ...options,
  });
  const pair = useMutation({
    mutationFn: ({
      key,
      ...json
    }: Keyed<{ transactionId: string; otherTransactionId: string; categoryId?: string | null }>) =>
      call(planApi.approvals.transfers.$post({ param: { planId }, json }, keyHeader(key))),
    onMutate: ({ transactionId, otherTransactionId }) => hide([transactionId, otherTransactionId], true),
    ...options,
  });
  const same = useMutation({
    mutationFn: ({ key, ...json }: Keyed<{ transactionId: string; sameAsId: string }>) =>
      call(planApi.approvals.same.$post({ param: { planId }, json }, keyHeader(key))),
    onMutate: ({ transactionId }) => hide([transactionId], true),
    ...options,
  });
  const dismiss = useMutation({
    mutationFn: ({ key, transactionIds }: Keyed<{ transactionIds: string[] }>) =>
      call(planApi.approvals.vanished.dismiss.$post({ param: { planId }, json: { transactionIds } }, keyHeader(key))),
    onMutate: ({ transactionIds }) => hide(transactionIds, false),
    ...options,
  });

  return {
    /** Approves up to `APPROVE_LIMIT` transactions in one write. */
    approve: (items: { transactionId: string; categoryId?: string | null }[]) =>
      approve.mutate(withKey({ items: items.slice(0, APPROVE_LIMIT) })),
    pair: (input: { transactionId: string; otherTransactionId: string; categoryId?: string | null }) =>
      pair.mutate(withKey(input)),
    /** Joins a bank transaction to the one already there that it is. */
    same: (input: { transactionId: string; sameAsId: string }) => same.mutate(withKey(input)),
    dismiss: (transactionIds: string[]) => dismiss.mutate(withKey({ transactionIds })),
  };
}
