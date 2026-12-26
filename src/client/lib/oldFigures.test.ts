import { onlineManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isOld, otherMonthsOld, watchOldFigures } from "./oldFigures";
import { changingMonths, refreshPlan } from "./refreshPlan";

const PLAN = "p1";
const keyOf = (month: string) => ["plan", PLAN, "month", month];
const NOVEMBER = "2026-11";
const DECEMBER = "2026-12";

let client: QueryClient;
let closers: (() => void)[];
/** Lets a read that's under way answer, or fail. */
let answer: (ok?: boolean) => Promise<void>;

function open(month: string) {
  const observer = new QueryObserver(client, {
    queryKey: keyOf(month),
    queryFn: () =>
      new Promise((resolve, reject) => {
        answer = async (ok = true) => {
          if (ok) resolve("new");
          else reject(new Error("No answer"));
          await new Promise((done) => setTimeout(done, 5));
        };
      }),
    staleTime: Infinity,
    retry: false,
  });
  const close = observer.subscribe(() => {});
  closers.push(close);
  return close;
}
const old = (month: string) => isOld(client, keyOf(month));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  client = new QueryClient();
  closers = [watchOldFigures(client)];
  client.setQueryData(keyOf(NOVEMBER), "saved");
  client.setQueryData(keyOf(DECEMBER), "saved");
});
afterEach(() => {
  for (const close of closers) close();
  client.clear();
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});

it("is old when opened after a change elsewhere, until the new figures arrive", async () => {
  open(NOVEMBER);
  void refreshPlan(client, PLAN);
  expect(old(NOVEMBER)).toBe(false);
  await answer();
  expect(old(DECEMBER)).toBe(false);
  open(DECEMBER);
  expect(old(DECEMBER)).toBe(true);
  await answer();
  expect(old(DECEMBER)).toBe(false);
  // A change made here from then on doesn't dim it.
  void refreshPlan(client, PLAN);
  expect(client.isFetching({ queryKey: keyOf(DECEMBER) })).toBe(1);
  expect(old(DECEMBER)).toBe(false);
});

it("is old when what was saved on the device is put back", async () => {
  await client.invalidateQueries({ refetchType: "none" });
  open(DECEMBER);
  expect(old(DECEMBER)).toBe(true);
});

it("isn't old for being read again with no change known", () => {
  open(DECEMBER);
  void client.refetchQueries({ queryKey: keyOf(DECEMBER) });
  expect(client.isFetching()).toBe(1);
  expect(old(DECEMBER)).toBe(false);
});

it("doesn't stay dimmed offline or when loading fails, and dims for the next try", async () => {
  await client.invalidateQueries({ refetchType: "none" });
  open(DECEMBER);
  await answer(false);
  expect(old(DECEMBER)).toBe(false);
  void client.refetchQueries({ queryKey: keyOf(DECEMBER) });
  expect(old(DECEMBER)).toBe(true);

  onlineManager.setOnline(false);
  open(NOVEMBER);
  expect(client.getQueryState(keyOf(NOVEMBER))?.fetchStatus).toBe("paused");
  expect(old(NOVEMBER)).toBe(false);
});

it("is old when another month is opened before the change is saved, and the changed month isn't", async () => {
  const close = open(NOVEMBER);
  changingMonths.start(PLAN);
  otherMonthsOld(client, PLAN, [NOVEMBER]);
  client.setQueryData(keyOf(NOVEMBER), "changed");
  expect(old(NOVEMBER)).toBe(false);
  close();
  open(DECEMBER);
  expect(old(DECEMBER)).toBe(true);
  changingMonths.end(PLAN);
  void refreshPlan(client, PLAN);
  expect(old(DECEMBER)).toBe(true);
  await answer();
  expect(old(DECEMBER)).toBe(false);
});

it("stays old when an amount shows before it's saved, as the rest is still old", async () => {
  await client.invalidateQueries({ refetchType: "none" });
  open(DECEMBER);
  client.setQueryData(keyOf(DECEMBER), "changed");
  expect(old(DECEMBER)).toBe(true);
  await answer();
  expect(old(DECEMBER)).toBe(false);
});
