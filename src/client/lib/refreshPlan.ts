/**
 * Refreshing a plan after a change (technical design §14). What the change affects is read again, once the last of
 * several quick changes is answered. A register someone has scrolled far back in reads only the pages they show on.
 */
import type { InfiniteData, Query, QueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { type PlanArea, planAreas } from "../../domain/planAreas";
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
 * Changes on their way to the server, by plan. Many show before they're answered, and reading while one is on its way
 * could show things as they were for a moment, such as when Ctrl-Z is pressed twice. So the last one to be answered
 * refreshes for them all.
 */
const changing = new Map<string, number>();
export const planChanging = (planId: string) => (changing.get(planId) ?? 0) > 0;

/** Every change to a plan calls this first in its `onMutate`, and `changeSettled` in its `onSettled`. */
export const changeStarted = (planId: string) => void changing.set(planId, (changing.get(planId) ?? 0) + 1);

/**
 * A change was answered, or failed: refreshes the plan, or leaves it to the last one still on its way. What `stands`
 * after it isn't read again (`refreshPlan`).
 */
export function changeSettled(
  queryClient: QueryClient,
  planId: string,
  result: Refreshes | undefined,
  stands?: (query: Query) => boolean,
) {
  changing.set(planId, Math.max(0, (changing.get(planId) ?? 0) - 1));
  return refreshPlan(queryClient, planId, result, stands);
}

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
    if (planChanging(planId)) return;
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

function refreshRegister(
  queryClient: QueryClient,
  planId: string,
  query: Query,
  touches: readonly RegisterTouch[],
): Promise<void> {
  waiting.set(query, [...(waiting.get(query) ?? []), ...touches]);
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
    if (waiting.has(query) && !running.has(query) && !planChanging(planId))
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

/** What a write's answer says about refreshing. Without a part of it, everything that part covers is read again. */
export interface Refreshes {
  /** Where it shows in the registers. */
  register?: RegisterTouch | null | undefined;
  /** The areas of the plan it affects. */
  affects?: readonly PlanArea[] | null | undefined;
}

/** What's to be read again for one or more changes. Null is everything, or every page of the registers. */
interface Round {
  areas: ReadonlySet<PlanArea> | null;
  touches: readonly RegisterTouch[] | null;
  /** In those areas, but still true as they're shown. */
  standing: ReadonlySet<Query>;
}

/** What answered changes left for the last one on its way to read, by plan. */
const leftOver = new Map<string, Round>();

/** The area a plan's query is in. Null for one the server doesn't speak for, such as the activity: every change reads it again. */
function areaOf({ queryKey }: Query): PlanArea | null {
  const name = queryKey[2] === "settle" && queryKey[3] === "count" ? "settle-count" : queryKey[2];
  return planAreas.find((area) => area === name) ?? null;
}

const affects = ({ areas }: Round, query: Query) => {
  const area = areaOf(query);
  return areas === null || area === null || areas.has(area);
};

function together(a: Round, b: Round): Round {
  /** A query stands after both when neither changes it: it stands after one, or isn't affected by it. */
  const stands = (q: Query) => [a, b].every((round) => round.standing.has(q) || !affects(round, q));
  return {
    areas: a.areas && b.areas && new Set([...a.areas, ...b.areas]),
    touches: a.touches && b.touches && [...a.touches, ...b.touches],
    standing: new Set([...a.standing, ...b.standing].filter(stands)),
  };
}

/** Marked out of date but left as they're shown, since they still stand. Only a change they don't stand after reads them. */
const leftStanding = new WeakSet<Query>();

/**
 * Reads a plan's data again after a write. `result` is the write's answer, which says what it affects and where it
 * shows in the registers; without it (the write failed, or wasn't one), everything is read again. Searches always are
 * when registers are affected, since a change can move a transaction in or out of them. What `stands` as it's shown is
 * only marked, to be read again when it's next opened.
 *
 * While another change is on its way, this only marks what's out of date, so a screen opened meanwhile reads it.
 */
export async function refreshPlan(
  queryClient: QueryClient,
  planId: string,
  result?: Refreshes,
  stands: (query: Query) => boolean = () => false,
) {
  const inPlan = (q: Query) => q.queryKey[0] === "plan" && q.queryKey[1] === planId;
  // `stands` is asked once, before anything below changes the queries.
  const own: Round = {
    areas: result?.affects ? new Set(result.affects) : null,
    touches: result?.register ? [result.register] : null,
    standing: new Set(queryClient.getQueryCache().findAll({ predicate: (q) => inPlan(q) && stands(q) })),
  };
  // Shared expenses and settlements show in the other plan too, so it's read again when it's next opened.
  void queryClient.invalidateQueries({
    predicate: (q) => q.queryKey[0] === "plan" && q.queryKey[1] !== planId,
    refetchType: "none",
  });

  const earlier = leftOver.get(planId);
  const round = earlier ? together(earlier, own) : own;
  const { touches, standing } = round;
  const affected = (q: Query) => inPlan(q) && affects(round, q);
  const partly = (q: Query) => touches !== null && isRegister(q, planId) && q.queryKey[4] === "any";

  if (planChanging(planId)) {
    leftOver.set(planId, round);
    // One without data yet is left to finish: its screen is waiting for it, and the last change reads it again.
    void queryClient.invalidateQueries({
      predicate: (q) => affected(q) && !partly(q) && q.state.data !== undefined,
      refetchType: "none",
    });
    return;
  }

  leftOver.delete(planId);
  void queryClient.cancelQueries({ predicate: (q) => affected(q) && mayMissWrite(q) });
  void queryClient.invalidateQueries({ predicate: (q) => standing.has(q), refetchType: "none" });
  for (const q of queryClient.getQueryCache().findAll({ predicate: affected })) {
    if (standing.has(q)) leftStanding.add(q);
    else leftStanding.delete(q);
  }
  // Marked before but not read since, such as when that failed.
  const unread = (q: Query) =>
    inPlan(q) &&
    q.state.isInvalidated &&
    q.state.fetchStatus === "idle" &&
    !(leftStanding.has(q) && q.state.status === "success");
  const toRead = (q: Query) => (affected(q) && !standing.has(q)) || unread(q);
  await Promise.all([
    queryClient.invalidateQueries({ predicate: (q) => toRead(q) && !partly(q) }),
    ...queryClient
      .getQueryCache()
      .findAll({ predicate: (q) => partly(q) && (toRead(q) || waiting.has(q)) })
      .map((q) => refreshRegister(queryClient, planId, q, touches ?? [])),
  ]);
}
