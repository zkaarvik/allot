/**
 * Server data for the account registers (product plan §5.3): pages of transactions for one account or
 * all of them, the plan's categories for pickers, and the writes for transactions and transfers.
 */
import {
  type InfiniteData,
  infiniteQueryOptions,
  keepPreviousData,
  type Query,
  type QueryClient,
  type QueryKey,
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type { InferRequestType, InferResponseType } from "hono/client";
import { call } from "./api";
import { type Keyed, keyHeader, planApi, retryWrite, useUndo, withKey, type Written } from "./plan";
import type { FilterQuery } from "./registerFilters";
import {
  changeSettled,
  changeStarted,
  fetchRegisterPage,
  type RegisterPage,
  type RegisterTransaction,
} from "./refreshPlan";
import { showToast } from "./toast";
import { announceChange } from "./undoKey";

export type { RegisterPage, RegisterTransaction };
export type CategoryGroup = InferResponseType<typeof planApi.categories.$get, 200>["groups"][number];

export type TransactionBody = InferRequestType<typeof planApi.transactions.$post>["json"];
export type TransferBody = InferRequestType<typeof planApi.transfers.$post>["json"];
export type TransferChange = Omit<TransferBody, "fromAccountId" | "toAccountId">;
/** A change, with what the form held when it was opened: what someone else changed since is kept. */
type Changed<T> = T & { opened?: T | undefined };

export const registerKeys = {
  /** Under the plan's key, so a write's refresh of the plan refreshes the registers too. */
  register: (planId: string, accountId: string | undefined, filters: FilterQuery | null = null) =>
    ["plan", planId, "register", accountId ?? "all", filters ?? "any"] as const,
  categories: (planId: string) => ["plan", planId, "categories"] as const,
};

/** Searches stay in memory this long once they're off the screen; they aren't saved on the device. */
const SEARCH_KEPT_MS = 5 * 60 * 1000;

export const registerQuery = (planId: string, accountId: string | undefined, filters: FilterQuery | null = null) =>
  infiniteQueryOptions({
    queryKey: registerKeys.register(planId, accountId, filters),
    queryFn: ({ pageParam }) => fetchRegisterPage(planId, accountId, { ...filters, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    // The list stays while the next search loads, instead of blinking at each letter.
    placeholderData: keepPreviousData,
    ...(filters ? { gcTime: SEARCH_KEPT_MS } : {}),
  });

export const categoriesQuery = (planId: string) =>
  queryOptions({
    queryKey: registerKeys.categories(planId),
    queryFn: () => call(planApi.categories.$get({ param: { planId } })),
  });

/**
 * Adding, changing and deleting transactions and transfers. Each call resolves with the write's
 * result, or rejects with an ApiError for the dialog to show, so the dialog stays open on a problem.
 * A successful write shows its summary with Undo and refreshes the plan.
 */
export function useTransactionWrites(planId: string) {
  const queryClient = useQueryClient();
  const undo = useUndo(planId);
  const options = {
    retry: retryWrite,
    onMutate: () => changeStarted(planId),
    onSuccess: (result: Written) => announceChange(planId, result, undo),
    onSettled: (result: Written | undefined) => changeSettled(queryClient, planId, result),
  };

  const create = useMutation({
    mutationFn: ({ key, ...json }: Keyed<TransactionBody>) =>
      call(planApi.transactions.$post({ param: { planId }, json }, keyHeader(key))),
    ...options,
  });
  const update = useMutation({
    mutationFn: ({ key, transactionId, ...json }: Keyed<Changed<TransactionBody> & { transactionId: string }>) =>
      call(planApi.transactions[":transactionId"].$put({ param: { planId, transactionId }, json }, keyHeader(key))),
    ...options,
  });
  const remove = useMutation({
    mutationFn: ({ key, transactionId }: Keyed<{ transactionId: string }>) =>
      call(planApi.transactions[":transactionId"].$delete({ param: { planId, transactionId } }, keyHeader(key))),
    ...options,
  });
  const createTransfer = useMutation({
    mutationFn: ({ key, ...json }: Keyed<TransferBody>) =>
      call(planApi.transfers.$post({ param: { planId }, json }, keyHeader(key))),
    ...options,
  });
  const updateTransfer = useMutation({
    mutationFn: ({ key, transactionId, ...json }: Keyed<Changed<TransferChange> & { transactionId: string }>) =>
      call(planApi.transfers[":transactionId"].$put({ param: { planId, transactionId }, json }, keyHeader(key))),
    ...options,
  });

  return {
    create: (body: TransactionBody) => create.mutateAsync(withKey(body)),
    update: (transactionId: string, body: Changed<TransactionBody>) =>
      update.mutateAsync(withKey({ ...body, transactionId })),
    remove: (transactionId: string) => remove.mutateAsync(withKey({ transactionId })),
    createTransfer: (body: TransferBody) => createTransfer.mutateAsync(withKey(body)),
    updateTransfer: (transactionId: string, body: Changed<TransferChange>) =>
      updateTransfer.mutateAsync(withKey({ ...body, transactionId })),
    pending:
      create.isPending || update.isPending || remove.isPending || createTransfer.isPending || updateTransfer.isPending,
  };
}

type Cleared = RegisterTransaction["cleared"];

interface BackIn {
  queryKey: QueryKey;
  transaction: RegisterTransaction;
}

/** The registers' order: newest first, then by ID, as the server sorts them. */
export const newestFirst = (a: RegisterTransaction, b: RegisterTransaction) =>
  a.date === b.date ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.date < b.date ? 1 : -1;

/** Whether a register's pages have any of these transactions. */
export const isListed = (data: Pick<InfiniteData<RegisterPage>, "pages"> | undefined, ids: readonly string[]) =>
  data?.pages.some((page) => page.transactions.some((t) => ids.includes(t.id))) ?? false;

/** A register's pages with a transaction back in its place, for one that had left the list. */
export function withTransaction<T extends Pick<InfiniteData<RegisterPage>, "pages">>(
  data: T,
  transaction: RegisterTransaction,
): T {
  if (isListed(data, [transaction.id])) return data;
  const { date, id } = transaction;
  // A cursor is "date|id" of the last transaction on its page.
  const index = data.pages.findIndex((page) => page.nextCursor === null || `${date}|${id}` >= page.nextCursor);
  if (index === -1) return data;
  const pages = data.pages.map((page, i) =>
    i === index ? { ...page, transactions: [...page.transactions, transaction].sort(newestFirst) } : page,
  );
  return { ...data, pages };
}

/** Whether all of a register's pages are being read again, not only the next one added on scrolling. */
const readingAgain = ({ state }: Query) => state.fetchStatus !== "idle" && !state.fetchMeta?.fetchMore;

/**
 * Shows transactions as cleared or not in every register, before the server answers. A reconciled one is already
 * cleared, so marking it cleared leaves it. Returns what puts them back.
 * A register that was out of date, or being read again, stays marked: showing this stops that read, and Query would
 * count what's shown as fresh. So `refreshPlan` reads all of its pages, not only the ones these transactions are on.
 * `backIn` puts a transaction back in a register it had left, such as one marked not cleared again while reconciling.
 */
export async function showCleared(
  queryClient: QueryClient,
  planId: string,
  transactionIds: readonly string[],
  cleared: boolean,
  backIn?: BackIn,
) {
  const queryKey = ["plan", planId, "register"];
  const ids = new Set(transactionIds);
  const marked = (t: RegisterTransaction): RegisterTransaction =>
    ids.has(t.id) && !(cleared && t.cleared === "reconciled")
      ? { ...t, cleared: cleared ? "cleared" : "uncleared" }
      : t;
  const registers = () => queryClient.getQueryCache().findAll({ queryKey });
  const due = new Set<Query>(registers().filter(readingAgain));
  await queryClient.cancelQueries({ queryKey });
  for (const query of registers()) if (query.state.isInvalidated) due.add(query);
  const previous = queryClient.getQueriesData<InfiniteData<RegisterPage>>({ queryKey });
  queryClient.setQueriesData<InfiniteData<RegisterPage>>(
    { queryKey },
    (data) =>
      data && { ...data, pages: data.pages.map((page) => ({ ...page, transactions: page.transactions.map(marked) })) },
  );
  if (backIn) {
    queryClient.setQueryData<InfiniteData<RegisterPage>>(
      backIn.queryKey,
      (data) => data && withTransaction(data, marked(backIn.transaction)),
    );
  }
  void queryClient.invalidateQueries({ predicate: (query) => due.has(query), refetchType: "none" });
  return () => {
    for (const [key, data] of previous) queryClient.setQueryData(key, data);
  };
}

/**
 * Marks a transaction cleared or not cleared, showing the change at once in every register. The mark it showed is sent
 * too, so one reconciled since then stays reconciled.
 */
export function useSetCleared(planId: string) {
  const queryClient = useQueryClient();
  const undo = useUndo(planId);
  const mutation = useMutation({
    mutationFn: ({
      key,
      transactionId,
      backIn: _,
      ...json
    }: Keyed<{ transactionId: string; cleared: boolean; shown: Cleared; backIn?: BackIn | undefined }>) =>
      call(
        planApi.transactions[":transactionId"].cleared.$put({ param: { planId, transactionId }, json }, keyHeader(key)),
      ),
    onMutate: async ({ transactionId, cleared, backIn }) => {
      changeStarted(planId);
      return { putBack: await showCleared(queryClient, planId, [transactionId], cleared, backIn) };
    },
    onError: (error, _vars, context) => {
      context?.putBack();
      showToast({ message: error.message, tone: "error" });
    },
    onSuccess: (result) => announceChange(planId, result, undo),
    onSettled: (result) => changeSettled(queryClient, planId, result),
    retry: retryWrite,
  });
  /** `onSaved` gets the change's activity ID once the registers are read again. */
  return (
    t: Pick<RegisterTransaction, "id" | "cleared">,
    cleared: boolean,
    { backIn, onSaved }: { backIn?: BackIn | undefined; onSaved?: (activityId: string) => void } = {},
  ) =>
    void mutation.mutateAsync(withKey({ transactionId: t.id, cleared, shown: t.cleared, backIn })).then(
      ({ activityId }) => onSaved?.(activityId),
      () => undefined, // `onError` has said it.
    );
}
