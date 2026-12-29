/**
 * Server data for one plan (technical design §14): queries keyed by plan and month, and the writes
 * the plan screen makes, with optimistic updates so an amount changes the moment it's typed.
 */
import { type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import type { InferResponseType } from "hono/client";
import { useEffect } from "react";
import { fundedShare } from "../../domain/budget";
import { type Cents, cents, negate } from "../../domain/money";
import { addMonths, type Month } from "../../domain/months";
import { api, ApiError, call, SERVER_STOPPED } from "./api";
import { otherMonthsOld } from "./oldFigures";
import { changeSettled, changeStarted, type Refreshes } from "./refreshPlan";
import { askToUndoSettlement, settlementMadeHere } from "./settlementUndo";
import { useThisMonth } from "./thisMonth";
import { showToast } from "./toast";
import { announceChange, changeRedone, type ChangeMade, changeUndone, forgetChange, forgetUndone } from "./undoKey";

export const planApi = api.plans[":planId"];

export type MonthView = InferResponseType<(typeof planApi.months)[":month"]["$get"], 200>;
export type MonthCategory = MonthView["groups"][number]["categories"][number];
export type AccountSummary = InferResponseType<typeof planApi.accounts.$get, 200>["accounts"][number];

export const planKeys = {
  all: (planId: string) => ["plan", planId] as const,
  month: (planId: string, month: Month) => ["plan", planId, "month", month] as const,
  accounts: (planId: string) => ["plan", planId, "accounts"] as const,
};

/** Whether a card has something to pay. It's marked, but not in red: owing on a card is ordinary. A loan's debt isn't marked, since it's paid down over years. */
export const owesOnCard = (account: Pick<AccountSummary, "kind" | "balance" | "closed">) =>
  account.kind === "credit_card" && account.balance < 0 && !account.closed;

export const monthQuery = (planId: string, month: Month) =>
  queryOptions({
    queryKey: planKeys.month(planId, month),
    queryFn: () => call(planApi.months[":month"].$get({ param: { planId, month } })),
  });

/** What each of the open plan's categories has available this month, by ID, for choosing one. Empty until it's read. */
export function useAvailable(): ReadonlyMap<string, number> {
  const { planId } = useParams({ strict: false });
  const month = useThisMonth();
  const view = useQuery({ ...monthQuery(planId ?? "", month), enabled: planId !== undefined }).data;
  return new Map(view?.groups.flatMap((g) => g.categories.map((c) => [c.id, c.available] as const)));
}

/** How long the open month is left alone before the ones beside it load, so going through months quickly loads only those opened. */
const BESIDE_AFTER_MS = 300;

/**
 * Loads the months before and after the open one, so the arrows open them without a wait. `ready` is whether the
 * open month is there and others can be read. Ones that are still fresh aren't asked for. A write makes them out of
 * date, but they're read again only once one is opened: most changes are followed by another in the same month.
 */
export function useMonthsBeside(planId: string, month: Month, ready: boolean) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => {
      for (const step of [-1, 1]) void queryClient.prefetchQuery(monthQuery(planId, addMonths(month, step)));
    }, BESIDE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [queryClient, planId, month, ready]);
}

export const accountsQuery = (planId: string) =>
  queryOptions({
    queryKey: planKeys.accounts(planId),
    queryFn: () => call(planApi.accounts.$get({ param: { planId } })),
  });

/**
 * Each write gets its own key when it starts, and keeps the key across retries, so a retry after a
 * lost response can't write twice (technical design §8).
 */
export type Keyed<T> = T & { key: string };
export const withKey = <T>(input: T): Keyed<T> => ({ ...input, key: crypto.randomUUID() });
export const keyHeader = (key: string) => ({ headers: { "Idempotency-Key": key } });

/**
 * Retry a write only when the request may not have reached the server, or the server stopped. After a dropped
 * connection the next try is refused as "offline" while it's checked, and the one after goes through if it's back.
 * A write that was offline from the start isn't retried: it's refused at once, never sent later.
 */
export const retryWrite = (failures: number, error: Error) =>
  error instanceof ApiError &&
  (error.code === "network" || error.code === SERVER_STOPPED || (error.code === "offline" && failures > 0)) &&
  failures < 2;

/** The month view with one category's assigned amount changed by `delta`, as the server will work it out. */
export function withAssigned(view: MonthView, categoryId: string, delta: number): MonthView {
  if (delta === 0) return view;
  return {
    ...view,
    waiting: cents(view.waiting - delta),
    assigned: cents(view.assigned + delta),
    groups: view.groups.map((g) => ({
      ...g,
      categories: g.categories.map((c) => {
        if (c.id !== categoryId) return c;
        const next = { ...c, assigned: cents(c.assigned + delta), available: cents(c.available + delta) };
        return { ...next, funded: fundedShare(next) };
      }),
    })),
  };
}

function useOptimisticMonth(planId: string, month: Month) {
  const queryClient = useQueryClient();
  const key = planKeys.month(planId, month);
  return {
    async apply(change: (view: MonthView) => MonthView) {
      changeStarted(planId);
      otherMonthsOld(queryClient, planId, [month]);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<MonthView>(key);
      if (previous) queryClient.setQueryData<MonthView>(key, change(previous));
      return { previous };
    },
    restore(context: { previous?: MonthView } | undefined) {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    settle: (result: Written | undefined) => changeSettled(queryClient, planId, result),
  };
}

/** What a change did to a month's assigned amounts, by the change's activity ID, so undoing or redoing it shows at once. */
const assignedBy = new Map<string, { month: Month; deltas: { categoryId: string; delta: number }[] }>();

/** Shows changes undone (`-1`) or made again (`1`) before the server has answered. Null when none only assigned money. */
async function showAgain(queryClient: QueryClient, planId: string, activityIds: string[], sign: 1 | -1) {
  const made = activityIds.flatMap((id) => assignedBy.get(id) ?? []);
  if (made.length === 0) return null;
  otherMonthsOld(
    queryClient,
    planId,
    made.map((m) => m.month),
  );
  const shown: { key: ReturnType<typeof planKeys.month>; previous: MonthView }[] = [];
  for (const { month, deltas } of made) {
    const key = planKeys.month(planId, month);
    await queryClient.cancelQueries({ queryKey: key });
    const previous = queryClient.getQueryData<MonthView>(key);
    if (!previous) continue;
    queryClient.setQueryData<MonthView>(
      key,
      deltas.reduce((view, { categoryId, delta }) => withAssigned(view, categoryId, sign * delta), previous),
    );
    shown.push({ key, previous });
  }
  return {
    restore: () => {
      for (const { key, previous } of shown.reverse()) queryClient.setQueryData(key, previous);
    },
  };
}

export type Written = ChangeMade & Refreshes;

/** After a write: remembers it for Ctrl-Z and says it (`announceChange`). After a failure: the error, in a toast. */
function announce(planId: string, undo: (activityId: string) => void) {
  return {
    onSuccess: (result: Written) => announceChange(planId, result, undo),
    onError: (error: Error) => showToast({ message: error.message, tone: "error" }),
  };
}

const REFUSED_UNDOS = new Set(["undo_conflict", "already_undone", "not_undoable", "activity_not_found"]);

/**
 * Undoes a change by its activity ID. A settlement is asked about first: one made here is known by its ID, and for
 * any other, `settlement` is what it says.
 */
export function useUndo(planId: string) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    // One at a time: a change in many parts is undone part by part, and the server refuses writes that keep colliding.
    scope: { id: `undo ${planId}` },
    mutationFn: ({ activityId, key }: Keyed<{ activityId: string }>) =>
      call(planApi.activity[":activityId"].undo.$post({ param: { planId, activityId } }, keyHeader(key))),
    retry: retryWrite,
    onMutate: ({ activityId }) => {
      changeStarted(planId);
      return showAgain(queryClient, planId, [activityId], -1);
    },
    onSuccess: (result, { activityId }) => {
      changeUndone(planId, activityId);
      showToast({ message: result.summary });
    },
    onError: (error, { activityId }, shown) => {
      shown?.restore();
      // Refused for good, so Ctrl-Z goes on to the one before. Otherwise it can be tried again.
      if (error instanceof ApiError && REFUSED_UNDOS.has(error.code)) forgetChange(planId, activityId);
      showToast({ message: error.message, tone: "error" });
    },
    onSettled: (result) => {
      // Undoing a merge puts its shared category matches back.
      void queryClient.invalidateQueries({ queryKey: ["sharing"] });
      return changeSettled(queryClient, planId, result);
    },
  });
  return (activityId: string, settlement = settlementMadeHere(activityId)) => {
    const undo = () => mutation.mutate(withKey({ activityId }));
    if (settlement) askToUndoSettlement({ settlement, undo });
    else undo();
  };
}

const REFUSED_REDOS = new Set(["redo_conflict", "not_undone", "not_redoable", "activity_not_found"]);

/** Makes an undone change again. One in several parts goes in the order they were made, as a part may need those before it. */
export function useRedo(planId: string) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async ({ parts }: { parts: Keyed<{ activityId: string }>[] }) => {
      let result: Written | undefined;
      for (const { activityId, key } of parts) {
        try {
          result = await call(
            planApi.activity[":activityId"].redo.$post({ param: { planId, activityId } }, keyHeader(key)),
          );
        } catch (error) {
          // Refused for good, so the next one goes on to the change after. Otherwise it can be tried again.
          if (error instanceof ApiError && REFUSED_REDOS.has(error.code))
            for (const part of parts) forgetUndone(planId, part.activityId);
          throw error;
        }
        changeRedone(planId, activityId);
      }
      return result;
    },
    retry: retryWrite,
    onMutate: ({ parts }) => {
      changeStarted(planId);
      return showAgain(
        queryClient,
        planId,
        parts.map((p) => p.activityId),
        1,
      );
    },
    onSuccess: (result) => {
      if (result) showToast({ message: result.summary });
    },
    onError: (error, _variables, shown) => {
      shown?.restore();
      showToast({ message: error.message, tone: "error" });
    },
    onSettled: (result, _error, { parts }) => {
      // Redoing a merge moves its shared category matches again.
      void queryClient.invalidateQueries({ queryKey: ["sharing"] });
      // The answer is about the last part only.
      return changeSettled(queryClient, planId, parts.length === 1 ? result : undefined);
    },
  });
  return (activityIds: string[]) =>
    mutation.mutate({ parts: activityIds.map((activityId) => withKey({ activityId })) });
}

/** `delta` is the change from the current assigned amount, for the optimistic update. */
export type AssignInput = { categoryId: string; amount: Cents; delta: number };
export type MoveInput = { fromCategoryId: string; toCategoryId: string; amount: Cents };

/** Sets a category's assigned amount for the month. */
export function useAssign(planId: string, month: Month) {
  const optimistic = useOptimisticMonth(planId, month);
  const undo = useUndo(planId);
  const messages = announce(planId, undo);
  const mutation = useMutation({
    mutationFn: ({ categoryId, amount, key }: Keyed<AssignInput>) =>
      call(
        planApi.months[":month"].assigned[":categoryId"].$put(
          { param: { planId, month, categoryId }, json: { amount } },
          keyHeader(key),
        ),
      ),
    onMutate: ({ categoryId, delta }) => optimistic.apply((view) => withAssigned(view, categoryId, delta)),
    onError: (error, _vars, context) => {
      optimistic.restore(context);
      messages.onError(error);
    },
    onSuccess: (result, { categoryId, delta }) => {
      assignedBy.set(result.activityId, { month, deltas: [{ categoryId, delta }] });
      messages.onSuccess(result);
    },
    onSettled: optimistic.settle,
    retry: retryWrite,
  });
  return (input: AssignInput) => mutation.mutate(withKey(input));
}

/** Moves money between two categories in the month. Covering overspending is a move. */
export function useMove(planId: string, month: Month) {
  const optimistic = useOptimisticMonth(planId, month);
  const undo = useUndo(planId);
  const messages = announce(planId, undo);
  const mutation = useMutation({
    mutationFn: ({ key, ...input }: Keyed<MoveInput>) =>
      call(planApi.months[":month"].moves.$post({ param: { planId, month }, json: input }, keyHeader(key))),
    onMutate: ({ fromCategoryId, toCategoryId, amount }) =>
      optimistic.apply((view) =>
        withAssigned(withAssigned(view, fromCategoryId, negate(amount)), toCategoryId, amount),
      ),
    onError: (error, _vars, context) => {
      optimistic.restore(context);
      messages.onError(error);
    },
    onSuccess: (result, { fromCategoryId, toCategoryId, amount }) => {
      const deltas = [
        { categoryId: fromCategoryId, delta: negate(amount) },
        { categoryId: toCategoryId, delta: amount },
      ];
      assignedBy.set(result.activityId, { month, deltas });
      messages.onSuccess(result);
    },
    onSettled: optimistic.settle,
    retry: retryWrite,
  });
  return (input: MoveInput) => mutation.mutate(withKey(input));
}

/** Adds a category group, or a category to a group. Undo is offered like any other change. */
export function useCreate(planId: string) {
  const queryClient = useQueryClient();
  const undo = useUndo(planId);
  const options = {
    // One at a time, so names added quickly one after another keep their order.
    scope: { id: `create-${planId}` },
    retry: retryWrite,
    onMutate: () => changeStarted(planId),
    onSuccess: announce(planId, undo).onSuccess,
    // Says which, since the next name may be in the field by now.
    onError: (error: Error, { name }: { name: string }) =>
      showToast({ message: `${name} wasn't added. ${error.message}`, tone: "error" }),
    onSettled: (result: Written | undefined) => changeSettled(queryClient, planId, result),
  };
  const group = useMutation({
    mutationFn: ({ key, name }: Keyed<{ name: string }>) =>
      call(planApi.groups.$post({ param: { planId }, json: { name } }, keyHeader(key))),
    ...options,
  });
  const category = useMutation({
    mutationFn: ({ key, ...json }: Keyed<{ groupId: string; name: string }>) =>
      call(planApi.categories.$post({ param: { planId }, json }, keyHeader(key))),
    ...options,
  });
  return {
    group: (name: string) => group.mutateAsync(withKey({ name })),
    category: (groupId: string, name: string) => category.mutateAsync(withKey({ groupId, name })),
  };
}

/**
 * A write from a menu or dialog. The promise resolves with the result, or rejects so a dialog can
 * show the problem in place; with `toastErrors` the problem shows in the toast instead. `showAtOnce` puts the change
 * on the screen before it's answered, and returns what puts it back if it fails.
 */
export function usePlanWrite<I, R extends Written>(
  planId: string,
  send: (input: I, key: string) => Promise<R>,
  {
    toastErrors = false,
    showAtOnce,
  }: { toastErrors?: boolean; showAtOnce?: (input: I) => Promise<() => void> | undefined } = {},
) {
  const queryClient = useQueryClient();
  const undo = useUndo(planId);
  const mutation = useMutation({
    mutationFn: ({ input, key }: Keyed<{ input: I }>) => send(input, key),
    retry: retryWrite,
    onMutate: async ({ input }) => {
      changeStarted(planId);
      return { putBack: await showAtOnce?.(input) };
    },
    onSuccess: (result: R) => announceChange(planId, result, undo),
    onError: (error: Error, _vars, context) => {
      context?.putBack?.();
      if (toastErrors) showToast({ message: error.message, tone: "error" });
    },
    onSettled: (result: R | undefined) => changeSettled(queryClient, planId, result),
  });
  return {
    run: (input: I) => mutation.mutateAsync(withKey({ input })),
    pending: mutation.isPending,
  };
}
