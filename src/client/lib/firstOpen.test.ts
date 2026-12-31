import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadHome, loadPlace } from "./firstOpen";
import { homePlan, type LastPlaces, rememberHomePlan, rememberPlace } from "./lastPlace";
import { meQuery } from "./queries";

const asked: string[] = [];
let kept: Map<string, string>;
let queryClient: QueryClient;

beforeEach(() => {
  asked.length = 0;
  kept = new Map();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.useFakeTimers({ now: new Date("2027-01-01T03:00:00Z"), toFake: ["Date"] });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  });
  // The server knows nobody and no plan, so every answer is a refusal.
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url.replace(/\?.*/, ""));
    return Response.json({ error: { code: "not_found", message: "There's no such plan." } }, { status: 404 });
  });
});

afterEach(() => {
  queryClient.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const load = (wide: boolean, code = vi.fn(async () => undefined)) => {
  loadHome(queryClient, wide, code);
  return code;
};

it("asks for the plan's code and figures without waiting for who it is", async () => {
  // Still December there.
  rememberHomePlan({ planId: "p1", timeZone: "America/Vancouver" });
  expect(load(true)).toHaveBeenCalledOnce();
  await vi.waitFor(() =>
    expect(asked.toSorted()).toEqual(["/api/me", "/api/plans/p1/accounts", "/api/plans/p1/months/2026-12"]),
  );
});

it("asks for the month last open", async () => {
  rememberHomePlan({ planId: "p1", timeZone: "America/Vancouver" });
  rememberPlace("p1", { month: "2026-10" });
  load(true);
  await vi.waitFor(() => expect(asked).toContain("/api/plans/p1/months/2026-10"));
});

it("asks for the accounts and categories on a phone, not the month", async () => {
  rememberHomePlan({ planId: "p1", timeZone: "America/Vancouver" });
  load(false);
  await vi.waitFor(() =>
    expect(asked.toSorted()).toEqual(["/api/me", "/api/plans/p1/accounts", "/api/plans/p1/categories"]),
  );
});

it("asks for the register last open on a phone, with what's above its rows", () => {
  rememberHomePlan({ planId: "p1", timeZone: "America/Vancouver" });
  /** What's asked for beside the categories when the accounts were last open here. */
  const lists = (accounts: LastPlaces["accounts"]) => {
    rememberPlace("p1", { accounts });
    load(false);
    const keys = queryClient
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey.slice(2));
    queryClient.clear();
    return keys.filter(([list]) => list !== undefined && list !== "accounts" && list !== "categories");
  };
  expect(lists({ accountId: "a1" })).toEqual([
    ["approvals", "a1"],
    ["connections"],
    ["scheduled"],
    ["register", "a1", "any"],
  ]);
  expect(lists({ view: "all" })).toEqual([["approvals", "all"], ["scheduled"], ["register", "all", "any"]]);
  // Only the list of accounts.
  expect(lists({})).toEqual([]);
});

it("asks only who it is when no plan has opened here, and survives code that doesn't load", async () => {
  load(
    true,
    vi.fn(async () => Promise.reject(new Error("offline"))),
  );
  await vi.waitFor(() => expect(asked).toEqual(["/api/me"]));
});

it("leaves it to the screens when there's saved data", () => {
  rememberHomePlan({ planId: "p1", timeZone: "America/Vancouver" });
  queryClient.setQueryData(meQuery.queryKey, { plans: [] } as never);
  expect(load(true)).not.toHaveBeenCalled();
  expect(asked).toEqual([]);
});

it("ignores a remembered plan it can't read", () => {
  for (const saved of ["", "null", "{}", '{"planId":"p1"}', '{"planId":"p1","timeZone":"Nowhere/Else"}']) {
    kept.set("allot-home-plan", saved);
    expect(homePlan()).toBeNull();
  }
});

describe("a plan's own address", () => {
  /** What's asked for beside who it is and the accounts, which every screen of a plan needs. */
  const figures = (path: string, { wide = true, search = {} } = {}) => {
    loadPlace(queryClient, wide, path, search);
    const keys = queryClient
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey);
    queryClient.clear();
    expect(keys.slice(0, 2)).toEqual([["me"], ["plan", "p1", "accounts"]]);
    return keys.slice(2).map((key) => key.slice(2));
  };

  /** What a register's screen has beside its rows, however it's filtered. */
  const beside = (account: string) => [
    ["approvals", account],
    ...(account === "all" ? [] : [["connections"]]),
    ["categories"],
  ];

  it("asks for the figures of the screen it opens", () => {
    expect(figures("/plans/p1/2026-10")).toEqual([["month", "2026-10"]]);
    expect(figures("/plans/p1/accounts")).toEqual([...beside("all"), ["scheduled"], ["register", "all", "any"]]);
    expect(figures("/plans/p1/accounts/a1")).toEqual([...beside("a1"), ["scheduled"], ["register", "a1", "any"]]);
    expect(figures("/plans/p1/accounts", { search: { view: "all", categories: ["none"] } })).toEqual([
      ...beside("all"),
      ["approvals", "all", "needs-category"],
      ["register", "all", { categories: "none" }],
    ]);
    expect(figures("/plans/p1/reports")).toEqual([["reports", "lookups"]]);
    expect(figures("/plans/p1/settle")).toEqual([["settle"]]);
    expect(figures("/plans/p1/settle/all", { search: { page: 2 } })).toEqual([
      ["settle"],
      ["settle", "settlements", 2],
    ]);
    expect(figures("/plans/p1/settle/s1")).toEqual([["settle"], ["settle", "settlement", "s1"]]);
    expect(figures("/plans/p1/activity")).toEqual([["activity"]]);
    expect(figures("/plans/p1/settings/plan")).toEqual([]);
  });

  it("asks for this month at the plan's bare address, once the time zone is known here", () => {
    expect(figures("/plans/p1")).toEqual([]);
    // Still December there.
    rememberHomePlan({ planId: "p2", timeZone: "America/Vancouver" });
    expect(figures("/plans/p1")).toEqual([["month", "2026-12"]]);
    expect(figures("/plans/p1/")).toEqual([["month", "2026-12"]]);
  });

  it("asks for a register on a phone only when one is open", () => {
    expect(figures("/plans/p1/accounts", { wide: false })).toEqual([]);
    expect(figures("/plans/p1/accounts", { wide: false, search: { view: "all" } })).toEqual([
      ...beside("all"),
      ["scheduled"],
      ["register", "all", "any"],
    ]);
    expect(figures("/plans/p1/accounts/a1", { wide: false })).toEqual([
      ...beside("a1"),
      ["scheduled"],
      ["register", "a1", "any"],
    ]);
  });

  it("asks for a register as it's filtered", () => {
    expect(figures("/plans/p1/accounts", { search: { q: 42, status: "nonsense" } })).toEqual([
      ...beside("all"),
      ["register", "all", { search: "42" }],
    ]);
    const search = { range: "this-month" };
    expect(figures("/plans/p1/accounts", { search })).toEqual(beside("all"));
    rememberHomePlan({ planId: "p1", timeZone: "America/Vancouver" });
    expect(figures("/plans/p1/accounts", { search })).toEqual([
      ...beside("all"),
      ["register", "all", { from: "2026-12-01", to: "2026-12-31" }],
    ]);
  });

  it("asks for nothing with saved data, or outside a plan", () => {
    loadPlace(queryClient, true, "/plaid/oauth", {});
    queryClient.setQueryData(meQuery.queryKey, { plans: [] } as never);
    loadPlace(queryClient, true, "/plans/p1/2026-10", {});
    expect(asked).toEqual([]);
    expect(queryClient.getQueryCache().getAll()).toHaveLength(1);
  });
});
