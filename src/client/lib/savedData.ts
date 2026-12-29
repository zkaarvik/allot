/**
 * The data Allot keeps on the device so it opens offline (product plan D21): TanStack Query's cache,
 * saved to IndexedDB for seven days. Only plan data, the household and the sharing setup are saved.
 */
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import {
  type PersistedClient,
  persistQueryClientRestore,
  persistQueryClientSubscribe,
} from "@tanstack/query-persist-client-core";
import { defaultShouldDehydrateQuery, type InfiniteData, type Query, type QueryClient } from "@tanstack/react-query";
import { del, get, set } from "idb-keyval";
import { connectionsQuery } from "./connections";
import { accountsQuery, monthQuery } from "./plan";
import { approvalsQuery } from "./approvals";
import { meQuery } from "./queries";
import { categoriesQuery, registerQuery } from "./register";
import { sharingQuery } from "./sharing";
import { monthOf, todayIn } from "../../domain/months";

/** How long saved data is kept. Unused queries stay in memory as long, or they'd drop out of what's saved. */
export const SAVED_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/** Pages of a register kept on the device: scrolling back through years shouldn't save them all. */
const SAVED_PAGES = 2;

/** The daily screens aren't read again for offline use when what's saved was read this recently. */
const RECENT_MS = 5 * 60 * 1000;

/** Reading the saved data must not hold up opening the app for longer than this. */
const RESTORE_LIMIT_MS = 2000;

/** Plan data that's only true at the moment it's asked for. */
const neverSaved = new Set(["import", "link-providers", "file-mapping", "payee-category", "reconcile"]);

export function isSaved(queryKey: readonly unknown[]): boolean {
  const [scope, , area, detail, filters] = queryKey;
  if (scope === "me" || scope === "sharing") return true;
  // A register is saved whole; its searches would pile up.
  if (area === "register" && filters !== "any") return false;
  return scope === "plan" && !neverSaved.has(String(area)) && !(area === "settle" && detail === "preview");
}

/** The cache as it's saved: only the newest pages of each register. */
export function trimmed(client: PersistedClient): PersistedClient {
  return {
    ...client,
    clientState: {
      ...client.clientState,
      queries: client.clientState.queries.map((query) => {
        const data = query.state.data as Partial<InfiniteData<unknown>> | undefined;
        if (!Array.isArray(data?.pages) || !Array.isArray(data.pageParams) || data.pages.length <= SAVED_PAGES)
          return query;
        return {
          ...query,
          state: {
            ...query.state,
            data: { pages: data.pages.slice(0, SAVED_PAGES), pageParams: data.pageParams.slice(0, SAVED_PAGES) },
          },
        };
      }),
    },
  };
}

/**
 * The cache as it's saved while a change is on its way: all out of date. What the change shows before it's answered
 * looks just read, and closing Allot now would leave that as the recent copy.
 */
export function outOfDate(client: PersistedClient): PersistedClient {
  return {
    ...client,
    clientState: {
      ...client.clientState,
      queries: client.clientState.queries.map((query) => ({
        ...query,
        state: { ...query.state, isInvalidated: true },
      })),
    },
  };
}

/** Recent saved data that was put back and not read since, with when it was read. */
const putBack = new WeakMap<object, number>();

/**
 * How long data counts as fresh. Going back to a screen or a tab within a minute shows what's there; changes made
 * here still refresh what they change at once. What was put back from the device never does, so a screen that shows
 * it asks for the latest.
 */
export const freshFor = (query: { state: { dataUpdatedAt: number } }) =>
  putBack.get(query) === query.state.dataUpdatedAt ? 0 : 60 * 1000;

/**
 * Marks everything put back as out of date: opening or reloading Allot always asks for what's on the screen, however
 * recently it was saved. The mark comes off what's recent, unless a change had put it there. A mark is saved too, and
 * one from opening Allot would look like a change's the next time. `freshFor` has screens read it all the same.
 */
export async function markPutBack(queryClient: QueryClient) {
  const recent = queryClient
    .getQueryCache()
    .getAll()
    .filter((query) => !query.isStaleByTime(RECENT_MS));
  // These are marked for a moment too, so `watchOldFigures` notes that their figures are old.
  await queryClient.invalidateQueries({ refetchType: "none" });
  for (const query of recent) {
    putBack.set(query, query.state.dataUpdatedAt);
    query.setState({ isInvalidated: false });
  }
}

let stopped = false;

/** Nothing more is saved from this tab, or with false, saving carries on. */
export function stopSavingData(stop: boolean) {
  stopped = stop;
}

export const SAVED_DATA_KEY = "allot-saved-data";

const persister = createAsyncStoragePersister({
  key: SAVED_DATA_KEY,
  storage: {
    getItem: (key) => get<string>(key),
    setItem: async (key, value: string) => {
      if (!stopped) await set(key, value);
    },
    removeItem: (key) => del(key),
  },
  serialize: (client) => JSON.stringify(trimmed(client)),
});

/**
 * Puts the saved data back, then keeps saving it as it changes. A new version of Allot starts afresh,
 * since the shape of the data may have changed. Without storage (some private windows) Allot works
 * as usual, online only.
 */
export async function restoreSavedData(queryClient: QueryClient) {
  const options = {
    queryClient,
    persister: {
      ...persister,
      persistClient: (client: PersistedClient) =>
        persister.persistClient(queryClient.isMutating() > 0 ? outOfDate(client) : client),
    },
    maxAge: SAVED_FOR_MS,
    buster: __BUILD_ID__,
    dehydrateOptions: {
      shouldDehydrateQuery: (query: Query) => defaultShouldDehydrateQuery(query) && isSaved(query.queryKey),
      shouldDehydrateMutation: () => false,
    },
  };
  await Promise.race([
    persistQueryClientRestore(options).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, RESTORE_LIMIT_MS)),
  ]);
  await markPutBack(queryClient);
  persistQueryClientSubscribe(options);
}

/** Clears plan data once the server says this person has no household here, or isn't who they were. */
export function forgetPlans(queryClient: QueryClient) {
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] === "plan" || query.queryKey[0] === "sharing" });
}

/**
 * Loads what the daily jobs need, so those screens open offline even if they weren't opened today: this
 * month, the accounts, what waits to be approved, and the newest transactions. Those read in the last few minutes,
 * also before a reload, aren't read again.
 */
export async function saveDailyScreens(queryClient: QueryClient, planId: string) {
  const me = queryClient.getQueryData(meQuery.queryKey);
  if (!me?.plans.some((p) => p.id === planId)) return;
  const fresh = { staleTime: RECENT_MS };
  const month = monthOf(todayIn(me.household.timeZone, Date.now()));
  await Promise.all([
    queryClient.prefetchQuery({ ...monthQuery(planId, month), ...fresh }),
    queryClient.prefetchQuery({ ...accountsQuery(planId), ...fresh }),
    queryClient.prefetchInfiniteQuery({ ...approvalsQuery(planId, undefined), ...fresh }),
    queryClient.prefetchQuery({ ...connectionsQuery(planId), ...fresh }),
    queryClient.prefetchQuery({ ...sharingQuery, ...fresh }),
    queryClient.prefetchQuery({ ...categoriesQuery(planId), ...fresh }),
    queryClient.prefetchInfiniteQuery({ ...registerQuery(planId, undefined), ...fresh }),
  ]);
}
