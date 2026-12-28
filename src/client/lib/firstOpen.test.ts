import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadHome } from "./firstOpen";
import { homePlan, rememberHomePlan, rememberPlace } from "./lastPlace";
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

it("asks for the accounts on a phone, not the month", async () => {
  rememberHomePlan({ planId: "p1", timeZone: "America/Vancouver" });
  load(false);
  await vi.waitFor(() => expect(asked.toSorted()).toEqual(["/api/me", "/api/plans/p1/accounts"]));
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
