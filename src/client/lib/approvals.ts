/**
 * Server data for approving (product plan §5.2): what waits in one account or all of them, and the
 * writes that approve, make a transfer, join two that are the same, and dismiss the notes about pending transactions the bank removed or changed. Each
 * write takes its transactions off the list at once and puts them back if it fails. After approving, the rest of the list
 * on the screen stays as it is, unless the change could affect it (`restStands`): reading it again looks up every payee's history.
 */
import { type Query, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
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
export type ChangedItem = ApprovalsView["changed"][number];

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

/** With fewer left on the screen while more wait, the list is read again for the next ones. */
const FEWEST_SHOWN = 100;

/** An approved transaction, as it was in the list, and the category it was given on the way. */
export interface Approved {
  t: ApprovalItem;
  categoryId?: string | null | undefined;
}

/**
 * Whether what the list says about the transactions left in it is still true after approving others. Approving adds
 * to a payee's history and takes one side out of the suggested pairs, so it asks:
 * - whether the category fits what's suggested for the payee's others. One more use of the suggested category can't change it.
 * - whether being shared or not fits what's said of the payee's others, in the same way.
 * - whether it was half of a suggested pair: its other half may now suit another.
 */
export function restStands(view: ApprovalsView, approved: readonly Approved[]): boolean {
  const left = view.transactions;
  if (left.length < FEWEST_SHOWN && view.total > left.length) return false;
  const ids = new Set(approved.map((a) => a.t.id));
  // Read before the approval was saved.
  if (left.some((t) => ids.has(t.id))) return false;
  if (approved.some(({ t }) => t.suggestedTransfer || t.suggestedSame)) return false;
  if (left.some((t) => t.suggestedTransfer && ids.has(t.suggestedTransfer.id))) return false;

  // Payees' names are unique in a plan.
  const byPayee = Map.groupBy(left, (t) => t.payee);
  return approved.every(({ t, categoryId }) => {
    // Transfers aren't part of a payee's history.
    if (t.payee === null || t.transferTransactionId) return true;
    const category = t.lines.length === 1 ? (categoryId ?? t.lines[0]!.categoryId) : null;
    const shared = t.lines.some((l) => l.shared !== null);
    return (byPayee.get(t.payee) ?? []).every((other) => {
      const suggests = other.needsCategory && other.lines.length === 1;
      if (suggests && category !== null && other.suggestedCategoryId !== category) return false;
      const sharable = !other.transferTransactionId && other.lines.every((l) => l.shared === null);
      return !sharable || other.suggestedShared === shared;
    });
  });
}

export function useApprovalWrites(planId: string) {
  const queryClient = useQueryClient();
  const undo = useUndo(planId);

  /** Takes transactions off every approval list and out of the accounts' counts, until the server answers. */
  async function hide(ids: readonly string[], counted: boolean) {
    changeStarted(planId);
    const gone = new Set(ids);
    // The lists as they were, except those already due to be read again: a read about to be cancelled, one that failed,
    // or a list out of date from before it was opened.
    const lists = new Map<Query, ApprovalsView>();
    for (const query of queryClient.getQueryCache().findAll({ queryKey: approvalKeys.all(planId) })) {
      const { data, fetchStatus, status, isInvalidated } = query.state;
      const due = fetchStatus !== "idle" || status !== "success" || (isInvalidated && !query.isActive());
      if (!due) lists.set(query, data as ApprovalsView);
    }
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
        // A split the bank changed waits to be approved again. Approving it leaves its note.
        changed: counted ? view.changed : view.changed.filter((c) => !gone.has(c.id)),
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
    return { previous, lists };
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
    onSettled: (result, _error, { items }, context) => {
      const categories = new Map(items.map((i) => [i.transactionId, i.categoryId]));
      /** Whether a list can stay as it is. A read that began meanwhile may be from before the approval. */
      const stands = (query: Query) => {
        const before = context?.lists.get(query);
        if (!result || !before || query.state.fetchStatus !== "idle") return false;
        const approved = before.transactions.flatMap((t) =>
          categories.has(t.id) ? [{ t, categoryId: categories.get(t.id) }] : [],
        );
        return approved.length === categories.size && restStands(query.state.data as ApprovalsView, approved);
      };
      return changeSettled(queryClient, planId, result, stands);
    },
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
  const dismissChanged = useMutation({
    mutationFn: ({ key, transactionIds }: Keyed<{ transactionIds: string[] }>) =>
      call(planApi.approvals.changed.dismiss.$post({ param: { planId }, json: { transactionIds } }, keyHeader(key))),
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
    dismissChanged: (transactionIds: string[]) => dismissChanged.mutate(withKey({ transactionIds })),
  };
}
