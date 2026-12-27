/**
 * Refreshing a plan after a change (technical design §14). Everything on the screen is read again,
 * except that a register someone has scrolled far back in reads only the pages the change shows on.
 */
import type { InfiniteData, Query, QueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api, call } from "./api";
import type { FilterQuery } from "./registerFilters";

const registerApi = api.plans[":planId"].transactions;

export type RegisterPage = InferResponseType<typeof registerApi.$get, 200>;
export type RegisterTransaction = RegisterPage["transactions"][number];
export type RegisterData = InfiniteData<RegisterPage, string | null>;

/** Where a write shows in the registers (`registerTouch` on the server). */
export interface RegisterTouch {
  dates: string[];
  lineIds: string[];
}

/**
 * Transactions in a page. The API allows 90, which leaves room for a page read again to have grown by
 * what was added to it.
 */
const PAGE_SIZE = 80;
const PAGE_LIMIT = 90;

export const fetchRegisterPage = (
  planId: string,
  accountId: string | undefined,
  { cursor, through, ...filters }: FilterQuery & { cursor: string | null; through?: string },
) =>
  call(
    registerApi.$get({
      param: { planId },
      query: {
        ...(accountId ? { accountId } : {}),
        ...filters,
        ...(cursor ? { cursor } : {}),
        ...(through ? { through } : {}),
        limit: String(through ? PAGE_LIMIT : PAGE_SIZE),
      },
    }),
  );

const dateOf = (cursor: string) => cursor.split("|")[0]!;

/** The indexes of the loaded pages a change shows on: those that reach its dates, or have its lines. */
export function touchedPages(data: RegisterData, touch: RegisterTouch): number[] {
  return data.pages.flatMap((page, i) => {
    const newest = data.pageParams[i];
    const onDate = touch.dates.some(
      (d) => (!newest || d <= dateOf(newest)) && (!page.nextCursor || d >= dateOf(page.nextCursor)),
    );
    const hasLine =
      touch.lineIds.length > 0 && page.transactions.some((t) => t.lines.some((l) => touch.lineIds.includes(l.id)));
    return onDate || hasLine ? [i] : [];
  });
}

/**
 * Changes to registers shown before the server has answered, by plan. Reading pages while one is on its
 * way could show its transaction as it was, so the last one to finish refreshes for them all.
 */
const changing = new Map<string, number>();
export const changingRegisters = {
  start: (planId: string) => void changing.set(planId, (changing.get(planId) ?? 0) + 1),
  end: (planId: string) => void changing.set(planId, Math.max(0, (changing.get(planId) ?? 0) - 1)),
};

/**
 * Changes to the plan's months shown before the server has answered, by plan. Reading a month while one is on its way
 * would show it as it was for a moment, such as when Ctrl-Z is pressed twice, so the last one to finish refreshes for
 * them all.
 */
const changingMonth = new Map<string, number>();
export const changingMonths = {
  start: (planId: string) => void changingMonth.set(planId, (changingMonth.get(planId) ?? 0) + 1),
  end: (planId: string) => void changingMonth.set(planId, Math.max(0, (changingMonth.get(planId) ?? 0) - 1)),
};

/** Whether a change to one of the plan's months is on its way. */
export const monthsChanging = (planId: string) => (changingMonth.get(planId) ?? 0) > 0;

/** What each register still has to read again, and the refresh that's doing it. */
const waiting = new WeakMap<Query, RegisterTouch[]>();
const running = new WeakMap<Query, Promise<void>>();

const isRegister = (query: Query, planId: string) =>
  query.queryKey[0] === "plan" && query.queryKey[1] === planId && query.queryKey[2] === "register";

/** Reads all of a register's loaded pages again, or marks it to be read again when it's next shown. */
function readAll(queryClient: QueryClient, query: Query) {
  waiting.delete(query);
  return queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true });
}

async function readTouched(queryClient: QueryClient, planId: string, query: Query): Promise<void> {
  const accountId = query.queryKey[3] === "all" ? undefined : String(query.queryKey[3]);
  for (;;) {
    if ((changing.get(planId) ?? 0) > 0) return;
    const touches = waiting.get(query);
    if (!touches) return;
    const before = query.state.data as RegisterData | undefined;
    if (!before || query.state.isInvalidated || query.state.fetchStatus !== "idle") return readAll(queryClient, query);

    waiting.delete(query);
    const indexes = touchedPages(before, {
      dates: touches.flatMap((t) => t.dates),
      lineIds: touches.flatMap((t) => t.lineIds),
    });
    if (indexes.length === 0) return;
    if (!query.isActive()) return readAll(queryClient, query);

    let pages: RegisterPage[];
    try {
      pages = await Promise.all(
        indexes.map(async (i) => {
          const through = before.pages[i]!.nextCursor;
          const page = await fetchRegisterPage(planId, accountId, {
            cursor: before.pageParams[i] ?? null,
            ...(through ? { through } : {}),
          });
          // More was added to the page than fits in one request.
          if (through && page.nextCursor) throw new Error("The page has grown too long.");
          return through ? { ...page, nextCursor: through } : page;
        }),
      );
    } catch {
      return readAll(queryClient, query);
    }
    if (query.state.fetchStatus !== "idle") return readAll(queryClient, query);
    if (query.state.data !== before) {
      // Something else changed the register meanwhile: read these pages again, on top of that.
      waiting.set(query, [...touches, ...(waiting.get(query) ?? [])]);
      continue;
    }
    const fresh = new Map(indexes.map((index, i) => [index, pages[i]!]));
    queryClient.setQueryData<RegisterData>(
      query.queryKey,
      { ...before, pages: before.pages.map((page, i) => fresh.get(i) ?? page) },
      // The other pages are as old as they were.
      { updatedAt: query.state.dataUpdatedAt },
    );
  }
}

function refreshRegister(queryClient: QueryClient, planId: string, query: Query, touch: RegisterTouch): Promise<void> {
  waiting.set(query, [...(waiting.get(query) ?? []), touch]);
  const current = running.get(query);
  // A refresh under way sees what was added when it finishes its pages, and reads those too.
  if (current) return current;
  const next = Promise.resolve().then(async () => {
    try {
      await readTouched(queryClient, planId, query);
    } finally {
      running.delete(query);
    }
    // Added in the moment it was finishing.
    if (waiting.has(query) && !running.has(query) && (changing.get(planId) ?? 0) === 0)
      await readTouched(queryClient, planId, query);
  });
  running.set(query, next);
  return next;
}

/**
 * Whether a query is being read, perhaps from before a write, in a way that marking it out of date doesn't start
 * again: its first read, or one in the background. Its answer would count as fresh, and stay. The category looked
 * up for a payee is left alone: the form that asked is waiting for it, and it's only a suggestion.
 */
const mayMissWrite = (query: Query) =>
  query.state.fetchStatus === "fetching" &&
  (query.state.data === undefined || !query.isActive()) &&
  query.queryKey[2] !== "payee-category";

/**
 * Reads a plan's data again after a write. `result` is the write's answer, which says where it shows in
 * the registers; without it (the write failed, or wasn't one), they're read again in full. Searches
 * always are, since a change can move a transaction in or out of them. What `stands` as it's shown is only marked,
 * to be read again when it's next opened.
 */
export async function refreshPlan(
  queryClient: QueryClient,
  planId: string,
  result?: { register?: RegisterTouch | null | undefined },
  stands: (query: Query) => boolean = () => false,
) {
  const touch = result?.register ?? null;
  const partly = (query: Query) => touch !== null && isRegister(query, planId) && query.queryKey[4] === "any";
  // Shared expenses and settlements show in the other plan too, so it's read again when it's next opened.
  void queryClient.invalidateQueries({
    predicate: (q) => q.queryKey[0] === "plan" && q.queryKey[1] !== planId,
    refetchType: "none",
  });
  // Asked once, before anything below changes the queries.
  const standing = new Set(
    queryClient
      .getQueryCache()
      .findAll({ queryKey: ["plan", planId] })
      .filter(stands),
  );
  void queryClient.cancelQueries({
    predicate: (q) => q.queryKey[0] === "plan" && q.queryKey[1] === planId && mayMissWrite(q),
  });
  const held = (query: Query) =>
    standing.has(query) || (monthsChanging(planId) && query.queryKey[2] === "month" && query.state.data !== undefined);
  void queryClient.invalidateQueries({
    predicate: (q) => q.queryKey[0] === "plan" && q.queryKey[1] === planId && held(q),
    refetchType: "none",
  });
  await Promise.all([
    queryClient.invalidateQueries({
      predicate: (q) => q.queryKey[0] === "plan" && q.queryKey[1] === planId && !partly(q) && !held(q),
    }),
    ...(touch
      ? queryClient
          .getQueryCache()
          .findAll({ predicate: partly })
          .map((q) => refreshRegister(queryClient, planId, q, touch))
      : []),
  ]);
}
