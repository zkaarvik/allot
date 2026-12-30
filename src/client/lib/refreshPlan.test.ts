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
  changeSettled,
  changeStarted,
  fetchRegisterPage,
  refreshPlan,
  type RegisterData,
  touchedPages,
} from "./refreshPlan";
import { showCleared } from "./register";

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

  /** Opens a screen's data, and counts how often it's read. */
  async function open(...name: string[]) {
    const queryKey = ["plan", "p1", ...name];
    const read = vi.fn(async () => "read");
    const close = new QueryObserver(client, { queryKey, queryFn: read, staleTime: Infinity }).subscribe(() => {});
    closers.push(close);
    await vi.waitFor(() => expect(client.getQueryData(queryKey)).toBe("read"));
    read.mockClear();
    return read;
  }
  const closers: (() => void)[] = [];
  afterEach(() => {
    for (const close of closers.splice(0)) close();
  });

  it("reads only the areas a change affects, and what the server doesn't speak for", async () => {
    const month = await open("month", "2026-01");
    const categories = await open("categories");
    const settle = await open("settle");
    const count = await open("settle", "count");
    const activity = await open("activity");
    await refreshPlan(client, "p1", { affects: ["month", "settle"], ...touch() });
    for (const read of [month, settle, activity]) expect(read).toHaveBeenCalledTimes(1);
    for (const read of [categories, count]) expect(read).not.toHaveBeenCalled();
    expect(server.asked).toHaveLength(0);

    await refreshPlan(client, "p1", { affects: null, ...touch() });
    for (const read of [categories, count]) expect(read).toHaveBeenCalledTimes(1);
  });

  it("waits for the last of several changes, then reads once what any of them affects", async () => {
    const month = await open("month", "2026-01");
    const accounts = await open("accounts");
    const categories = await open("categories");
    for (let i = 0; i < 3; i++) changeStarted("p1");
    await changeSettled(client, "p1", { affects: ["accounts", "register"], ...touch(dateAt(10)) });
    await changeSettled(client, "p1", { affects: ["month"], ...touch() });
    for (const read of [month, accounts, categories]) expect(read).not.toHaveBeenCalled();
    expect(server.asked).toHaveLength(0);

    await changeSettled(client, "p1", { affects: ["accounts", "register"], ...touch(dateAt(200)) });
    for (const read of [month, accounts]) expect(read).toHaveBeenCalledTimes(1);
    expect(categories).not.toHaveBeenCalled();
    // Two pages, one for each change that shows in the register.
    expect(server.asked).toHaveLength(2);

    // Nothing is left over for the next one.
    changeStarted("p1");
    await changeSettled(client, "p1", { affects: ["month"], ...touch() });
    expect(accounts).toHaveBeenCalledTimes(1);
    expect(server.asked).toHaveLength(2);
  });

  it("reads everything after the last change when one of them failed", async () => {
    const categories = await open("categories");
    changeStarted("p1");
    changeStarted("p1");
    await changeSettled(client, "p1", undefined);
    expect(categories).not.toHaveBeenCalled();
    await changeSettled(client, "p1", { affects: ["month"], ...touch() });
    expect(categories).toHaveBeenCalledTimes(1);
    expect(server.asked.length).toBeGreaterThanOrEqual(5);
  });

  it("only marks what stands after a change, until one that it doesn't stand after", async () => {
    const approvals = await open("approvals", "all");
    const month = await open("month", "2026-01");
    const stands = (q: { queryKey: readonly unknown[] }) => q.queryKey[2] === "approvals";
    const approved = { affects: ["month", "approvals"] as const, ...touch() };
    const marked = () => client.getQueryState(["plan", "p1", "approvals", "all"])?.isInvalidated;
    await refreshPlan(client, "p1", approved, stands);
    expect(month).toHaveBeenCalledTimes(1);
    expect(marked()).toBe(true);

    // Still marked, but a change elsewhere doesn't read it.
    await refreshPlan(client, "p1", { affects: ["month"], ...touch() });
    expect(approvals).not.toHaveBeenCalled();

    // Quick changes: it stands after both, and one that doesn't affect it.
    for (let i = 0; i < 3; i++) changeStarted("p1");
    await changeSettled(client, "p1", approved, stands);
    await changeSettled(client, "p1", { affects: ["month"], ...touch() });
    await changeSettled(client, "p1", approved, stands);
    expect(month).toHaveBeenCalledTimes(3);
    expect(approvals).not.toHaveBeenCalled();
    expect(marked()).toBe(true);

    // It doesn't stand after the first of these.
    for (let i = 0; i < 2; i++) changeStarted("p1");
    await changeSettled(client, "p1", { affects: ["approvals"], ...touch() });
    await changeSettled(client, "p1", approved, stands);
    expect(approvals).toHaveBeenCalledTimes(1);
    expect(marked()).toBe(false);
  });

  it("marks what a change affects while others are on their way, so a screen opened meanwhile reads it", async () => {
    client.setQueryData(["plan", "p1", "month", "2026-02"], "before");
    client.setQueryData(["plan", "p1", "categories"], "before");
    changeStarted("p1");
    changeStarted("p1");
    await changeSettled(client, "p1", { affects: ["month"], ...touch() });
    expect(client.getQueryState(["plan", "p1", "month", "2026-02"])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["plan", "p1", "categories"])?.isInvalidated).toBe(false);
    await changeSettled(client, "p1", { affects: ["month"], ...touch() });
  });

  it("reads every page again when ticks cancel the reading an earlier change asked for", async () => {
    server.rows.find((r) => r.key === keyAt(10))!.memo = "renamed";
    let release = () => {};
    server.gate = new Promise((resolve) => (release = resolve));
    const renamed = refreshPlan(client, "p1", { affects: ["register"], register: null });
    await vi.waitFor(() => expect(server.asked).toHaveLength(1));

    // Two quick ticks on other pages: the second finds nothing being read, only what the first left to be read.
    for (const i of [200, 300]) {
      changeStarted("p1");
      await showCleared(client, "p1", [keyAt(i)], true);
    }
    release();
    await renamed;
    expect(memoOf(keyAt(10))).toBe("");
    for (const i of [200, 300]) await changeSettled(client, "p1", { affects: ["register"], ...touch(dateAt(i)) });
    expect(memoOf(keyAt(10))).toBe("renamed");
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  });

  it("shows marks at once, and keeps a reconciled one so when it's marked cleared", async () => {
    const [cleared, reconciled] = [keyAt(1), keyAt(2)];
    const markOf = (id: string) => data().pages[0]!.transactions.find((t) => t.id === id)?.cleared;
    client.setQueryData<RegisterData>(key, (all) => ({
      ...all!,
      pages: all!.pages.map((page) => ({
        ...page,
        transactions: page.transactions.map((t) => (t.id === reconciled ? { ...t, cleared: "reconciled" } : t)),
      })),
    }));
    await showCleared(client, "p1", [cleared, reconciled], true);
    expect([markOf(cleared), markOf(reconciled)]).toEqual(["cleared", "reconciled"]);
    const putBack = await showCleared(client, "p1", [cleared, reconciled], false);
    expect([markOf(cleared), markOf(reconciled)]).toEqual(["uncleared", "uncleared"]);
    putBack();
    expect([markOf(cleared), markOf(reconciled)]).toEqual(["cleared", "reconciled"]);
  });

  it("reads only the tick's page when nothing else was being read, or only the next page was", async () => {
    const tick = async () => {
      changeStarted("p1");
      await showCleared(client, "p1", [keyAt(200)], true);
      server.asked = [];
      await changeSettled(client, "p1", { affects: ["register"], ...touch(dateAt(200)) });
      expect(server.asked).toHaveLength(1);
    };
    await tick();

    client.setQueryData<RegisterData>(key, (all) => ({
      pages: all!.pages.slice(0, 4),
      pageParams: all!.pageParams.slice(0, 4),
    }));
    let release = () => {};
    server.gate = new Promise((resolve) => (release = resolve));
    const observer = new InfiniteQueryObserver(client, options);
    const next = observer.fetchNextPage();
    expect(client.getQueryState(key)?.fetchStatus).toBe("fetching");
    server.gate = null;
    await tick();
    release();
    await next;
  });

  it("finishes a register's pages after a change that doesn't touch registers", async () => {
    let release = () => {};
    server.gate = new Promise((resolve) => (release = resolve));
    server.rows.find((r) => r.key === keyAt(10))!.memo = "changed";
    const first = refreshPlan(client, "p1", { affects: ["register"], ...touch(dateAt(10)) });
    await vi.waitFor(() => expect(server.asked).toHaveLength(1));
    // Shown at once in the register, so the pages being read have to be read again.
    changeStarted("p1");
    const [newest, ...rest] = data().pages;
    const shownAtOnce = newest!.transactions.map((t) => (t.id === keyAt(11) ? { ...t, memo: "at once" } : t));
    client.setQueryData<RegisterData>(key, { ...data(), pages: [{ ...newest!, transactions: shownAtOnce }, ...rest] });
    release();
    await first;
    expect(memoOf(keyAt(10))).toBe("");
    await changeSettled(client, "p1", { affects: ["month"], ...touch() });
    expect(memoOf(keyAt(10))).toBe("changed");
  });
});

describe("touchedPages", () => {
  it("finds the page with a line, and both pages that share a date", () => {
    expect(touchedPages(data(), { dates: [], lineIds: [`line ${keyAt(170)}`] })).toEqual([2]);
    expect(touchedPages(data(), { dates: [dateAt(79)], lineIds: [] })).toEqual([0, 1]);
  });
});
