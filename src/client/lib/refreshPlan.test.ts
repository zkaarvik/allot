import { InfiniteQueryObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A made-up server: transactions by key "date|id", newest first, answered as the register API does. */
const server = vi.hoisted(() => ({
  rows: [] as { key: string; memo: string }[],
  asked: [] as Record<string, string>[],
  gate: null as Promise<void> | null,
}));
vi.mock("./api", () => ({
  call: (p: Promise<unknown>) => p,
  api: {
    plans: {
      ":planId": {
        transactions: {
          $get: async ({ query }: { query: Record<string, string> }) => {
            server.asked.push(query);
            const found = server.rows
              .filter((r) => (!query.cursor || r.key < query.cursor) && (!query.through || r.key >= query.through))
              .sort((a, b) => (a.key < b.key ? 1 : -1));
            // The answer is as the data was when it was asked for.
            const limit = Number(query.limit);
            const page = found
              .slice(0, limit)
              .map((r) => ({ id: r.key, memo: r.memo, lines: [{ id: `line ${r.key}` }] }));
            const answer = {
              transactions: page,
              nextCursor: found.length > limit ? page.at(-1)!.id : null,
              total: null,
            };
            if (server.gate) await server.gate;
            return answer;
          },
        },
      },
    },
  },
}));

import {
  changingMonths,
  changingRegisters,
  fetchRegisterPage,
  refreshPlan,
  type RegisterData,
  touchedPages,
} from "./refreshPlan";

const key = ["plan", "p1", "register", "all", "any"];
const dateAt = (i: number) => new Date(Date.UTC(2026, 0, 1) - i * 86_400_000).toISOString().slice(0, 10);
const keyAt = (i: number) => `${dateAt(i)}|x`;
const options = {
  queryKey: key,
  queryFn: ({ pageParam }: { pageParam: string | null }) => fetchRegisterPage("p1", undefined, { cursor: pageParam }),
  initialPageParam: null as string | null,
  getNextPageParam: (page: { nextCursor: string | null }) => page.nextCursor,
  staleTime: Infinity,
};

let client: QueryClient;
let stop: () => void;
const data = () => client.getQueryData<RegisterData>(key)!;
const shown = () => data().pages.flatMap((p) => p.transactions.map((t) => t.id));
const memoOf = (id: string) =>
  data()
    .pages.flatMap((p) => p.transactions)
    .find((t) => t.id === id)?.memo;
const inOrder = () =>
  server.rows
    .map((r) => r.key)
    .sort()
    .reverse();

beforeEach(async () => {
  server.rows = Array.from({ length: 400 }, (_, i) => ({ key: keyAt(i), memo: "" }));
  server.gate = null;
  client = new QueryClient();
  const observer = new InfiniteQueryObserver(client, options);
  stop = observer.subscribe(() => {});
  await observer.refetch();
  while (observer.getCurrentResult().hasNextPage) await observer.fetchNextPage();
  expect(data().pages).toHaveLength(5);
  server.asked = [];
});
afterEach(() => {
  stop();
  client.clear();
});

const touch = (...dates: string[]) => ({ register: { dates, lineIds: [] } });

describe("refreshPlan", () => {
  it("reads only the page a change is on", async () => {
    server.rows.find((r) => r.key === keyAt(200))!.memo = "changed";
    await refreshPlan(client, "p1", touch(dateAt(200)));
    expect(server.asked).toHaveLength(1);
    expect(memoOf(keyAt(200))).toBe("changed");
    expect(shown()).toEqual(inOrder());
  });

  it("keeps every transaction once when one is added, moved to another page or removed", async () => {
    const added = `${dateAt(79)}|z`;
    server.rows.push({ key: added, memo: "" });
    await refreshPlan(client, "p1", touch(dateAt(79)));
    expect(shown()).toEqual(inOrder());

    server.rows = [...server.rows.filter((r) => r.key !== added), { key: `${dateAt(300)}|z`, memo: "" }];
    await refreshPlan(client, "p1", touch(dateAt(79), dateAt(300)));
    expect(shown()).toEqual(inOrder());

    // The last transaction of a page, which the next page starts after.
    server.rows = server.rows.filter((r) => r.key !== keyAt(79));
    await refreshPlan(client, "p1", touch(dateAt(79)));
    expect(shown()).toEqual(inOrder());
  });

  it("reads everything again when a page has grown too long, or the change isn't known", async () => {
    for (let i = 0; i < 15; i++) server.rows.push({ key: `${dateAt(100)}|z${String(i).padStart(2, "0")}`, memo: "" });
    await refreshPlan(client, "p1", touch(dateAt(100)));
    // As many pages as before; the transactions pushed past the last one load on scrolling there.
    expect(shown()).toEqual(inOrder().slice(0, 400));
    expect(data().pages.at(-1)?.nextCursor).not.toBeNull();

    server.asked = [];
    await refreshPlan(client, "p1", { register: null });
    expect(server.asked.length).toBeGreaterThanOrEqual(5);
  });

  it("drops a month being read in the background, which may be from before the change", async () => {
    const queryKey = ["plan", "p1", "month", "2026-02"];
    let answer = (_: string) => {};
    const before = client.prefetchQuery({
      queryKey,
      queryFn: () => new Promise<string>((resolve) => (answer = resolve)),
    });
    await refreshPlan(client, "p1", touch());
    answer("before");
    await before;
    expect(client.getQueryData(queryKey)).toBeUndefined();
    await client.prefetchQuery({ queryKey, queryFn: async () => "after", staleTime: Infinity });
    expect(client.getQueryData(queryKey)).toBe("after");
  });

  it("starts a screen's first read again when it began before the change", async () => {
    const queryKey = ["plan", "p1", "reconcile", "a1"];
    const answers: ((balance: string) => void)[] = [];
    const observer = new QueryObserver(client, {
      queryKey,
      queryFn: () => new Promise<string>((resolve) => answers.push(resolve)),
    });
    const unsubscribe = observer.subscribe(() => {});
    expect(answers).toHaveLength(1);
    const refreshed = refreshPlan(client, "p1", touch());
    answers[0]!("before");
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    expect(observer.getCurrentResult().isPending).toBe(true);
    answers[1]!("after");
    await refreshed;
    expect(observer.getCurrentResult()).toMatchObject({ data: "after", isError: false });
    unsubscribe();
  });

  it("doesn't cut off the category being looked up for a payee", async () => {
    let answer = (_: string) => {};
    const asked = client.fetchQuery({
      queryKey: ["plan", "p1", "payee-category", "x"],
      queryFn: () => new Promise<string>((resolve) => (answer = resolve)),
    });
    await refreshPlan(client, "p1", touch());
    answer("groceries");
    await expect(asked).resolves.toBe("groceries");
  });

  it("leaves registers alone when nothing in them changed, and refreshes the rest of the plan", async () => {
    const month = vi.fn(async () => "month");
    const unsubscribe = new QueryObserver(client, {
      queryKey: ["plan", "p1", "month", "2026-01"],
      queryFn: month,
    }).subscribe(() => {});
    await vi.waitFor(() => expect(client.getQueryData(["plan", "p1", "month", "2026-01"])).toBe("month"));
    await refreshPlan(client, "p1", touch());
    expect(server.asked).toHaveLength(0);
    expect(month).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("marks the other plan to be read again when it's opened", async () => {
    client.setQueryData(["plan", "p2", "settle"], "theirs");
    await refreshPlan(client, "p1", touch());
    expect(client.getQueryState(["plan", "p2", "settle"])?.isInvalidated).toBe(true);
  });

  it("reads the pages again when a second change lands while the first is being read", async () => {
    let open = () => {};
    server.gate = new Promise((resolve) => (open = resolve));
    server.rows.find((r) => r.key === keyAt(10))!.memo = "first";
    const one = refreshPlan(client, "p1", touch(dateAt(10)));
    await vi.waitFor(() => expect(server.asked).toHaveLength(1));
    server.rows.find((r) => r.key === keyAt(11))!.memo = "second";
    const two = refreshPlan(client, "p1", touch(dateAt(11)));
    open();
    await Promise.all([one, two]);
    expect([memoOf(keyAt(10)), memoOf(keyAt(11))]).toEqual(["first", "second"]);
  });

  it("leaves a month alone while a change to it is shown but not answered yet, then reads it", async () => {
    const queryKey = ["plan", "p1", "month", "2026-03"];
    const month = vi.fn(async () => "month");
    const leave = new QueryObserver(client, { queryKey, queryFn: month, staleTime: Infinity }).subscribe(() => {});
    await vi.waitFor(() => expect(client.getQueryData(queryKey)).toBe("month"));
    changingMonths.start("p1");
    await refreshPlan(client, "p1");
    expect(month).toHaveBeenCalledTimes(1);
    changingMonths.end("p1");
    await refreshPlan(client, "p1");
    expect(month).toHaveBeenCalledTimes(2);
    leave();
  });

  it("waits for a change already shown but not answered yet, then reads the pages for both", async () => {
    changingRegisters.start("p1");
    changingRegisters.start("p1");
    changingRegisters.end("p1");
    await refreshPlan(client, "p1", touch(dateAt(10)));
    expect(server.asked).toHaveLength(0);
    changingRegisters.end("p1");
    await refreshPlan(client, "p1", touch(dateAt(200)));
    expect(server.asked).toHaveLength(2);
  });
});

describe("touchedPages", () => {
  it("finds the page with a line, and both pages that share a date", () => {
    expect(touchedPages(data(), { dates: [], lineIds: [`line ${keyAt(170)}`] })).toEqual([2]);
    expect(touchedPages(data(), { dates: [dateAt(79)], lineIds: [] })).toEqual([0, 1]);
  });
});
