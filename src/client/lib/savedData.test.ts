import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { PersistedClient } from "@tanstack/query-persist-client-core";
import { isOld, watchOldFigures } from "./oldFigures";
import { freshFor, isSaved, markPutBack, outOfDate, trimmed } from "./savedData";

describe("isSaved", () => {
  it("keeps plan data, the household and the sharing setup", () => {
    expect(isSaved(["me"])).toBe(true);
    expect(isSaved(["sharing"])).toBe(true);
    expect(isSaved(["plan", "p1", "month", "2026-12"])).toBe(true);
    expect(isSaved(["plan", "p1", "settle"])).toBe(true);
    // So the list of payees opens at once the next time Allot does.
    expect(isSaved(["plan", "p1", "payees"])).toBe(true);
  });

  it("leaves out bank link sessions, imports, settlement previews and dev data", () => {
    expect(isSaved(["link-session", "p1", "fake"])).toBe(false);
    expect(isSaved(["plan", "p1", "link-providers"])).toBe(false);
    expect(isSaved(["plan", "p1", "import", "report"])).toBe(false);
    expect(isSaved(["plan", "p1", "settle", "preview", "t1"])).toBe(false);
    expect(isSaved(["dev", "users"])).toBe(false);
  });
});

describe("isSaved for registers", () => {
  it("keeps a register, and leaves out its searches", () => {
    expect(isSaved(["plan", "p1", "register", "all", "any"])).toBe(true);
    expect(isSaved(["plan", "p1", "register", "all", { search: "costco" }])).toBe(false);
  });
});

describe("trimmed", () => {
  const client = (data: unknown) =>
    ({
      timestamp: 0,
      buster: "",
      clientState: { mutations: [], queries: [{ queryKey: ["plan"], queryHash: "h", state: { data } }] },
    }) as unknown as PersistedClient;
  const dataOf = (c: PersistedClient) => c.clientState.queries[0]?.state.data;

  it("saves only the newest pages of a register", () => {
    expect(dataOf(trimmed(client({ pages: ["a", "b", "c"], pageParams: [null, "x", "y"] })))).toEqual({
      pages: ["a", "b"],
      pageParams: [null, "x"],
    });
  });

  it("leaves other data as it is", () => {
    const month = { waiting: 100 };
    expect(dataOf(trimmed(client(month)))).toBe(month);
  });
});

describe("markPutBack", () => {
  const RECENT = { staleTime: 5 * 60_000 };
  const queryKey = ["plan", "p1", "approvals", "all"];

  /** Allot just opened, with a list put back that was read so many minutes ago. */
  async function opened({ minutesAgo, changed = false }: { minutesAgo: number; changed?: boolean }) {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: freshFor } } });
    watchOldFigures(client);
    client.setQueryData(queryKey, "saved", { updatedAt: Date.now() - minutesAgo * 60_000 });
    if (changed) await client.invalidateQueries({ queryKey });
    await markPutBack(client);
    const read = vi.fn(async () => "latest");
    return {
      client,
      read,
      saveForOffline: () => client.prefetchQuery({ queryKey, queryFn: read, ...RECENT }),
      show: () => new QueryObserver(client, { queryKey, queryFn: read }).subscribe(() => {}),
    };
  }

  it("doesn't read again for offline use what was read minutes ago, nor after another reload", async () => {
    const { client, read, saveForOffline } = await opened({ minutesAgo: 2 });
    await saveForOffline();
    await markPutBack(client);
    await saveForOffline();
    expect(read).not.toHaveBeenCalled();
  });

  it("reads it again when it's older, or a change was made since it was read", async () => {
    for (const saved of [{ minutesAgo: 6 }, { minutesAgo: 2, changed: true }]) {
      const { read, saveForOffline } = await opened(saved);
      await saveForOffline();
      expect(read).toHaveBeenCalledOnce();
    }
  });

  it("reads it again after a change made since Allot opened", async () => {
    const { client, read, saveForOffline } = await opened({ minutesAgo: 2 });
    await client.invalidateQueries({ queryKey, refetchType: "none" });
    await saveForOffline();
    expect(read).toHaveBeenCalledOnce();
  });

  it("asks at once for what's on the screen, however recent, and then counts it as fresh", async () => {
    const { client, read, show } = await opened({ minutesAgo: 0 });
    const close = show();
    expect(read).toHaveBeenCalledOnce();
    expect(isOld(client, queryKey)).toBe(true);
    await vi.waitFor(() => expect(client.getQueryData(queryKey)).toBe("latest"));
    close();
    show()();
    expect(read).toHaveBeenCalledOnce();
  });
});

describe("outOfDate", () => {
  it("marks all that's saved, and keeps its data", () => {
    const state = { data: "shown", isInvalidated: false };
    const client = {
      timestamp: 0,
      buster: "",
      clientState: { mutations: [], queries: [{ queryKey: ["plan"], queryHash: "h", state }] },
    } as unknown as PersistedClient;
    expect(outOfDate(client).clientState.queries[0]?.state).toEqual({ data: "shown", isInvalidated: true });
    expect(state.isInvalidated).toBe(false);
  });
});
