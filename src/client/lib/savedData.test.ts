import { describe, expect, it } from "vitest";
import type { PersistedClient } from "@tanstack/query-persist-client-core";
import { isSaved, trimmed } from "./savedData";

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
