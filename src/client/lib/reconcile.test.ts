/** What the Reconcile dialog lists as transactions are marked cleared, and marked not cleared again. */
import { expect, test } from "vitest";
import { toCheckOff } from "./reconcile";
import { type RegisterPage, type RegisterTransaction, withTransaction } from "./register";

const transaction = (id: string, date: string, cleared: RegisterTransaction["cleared"] = "uncleared") =>
  ({ id, date, cleared }) as RegisterTransaction;
const shown = (rows: readonly RegisterTransaction[]) => rows.map((t) => `${t.id} ${t.cleared}`);

const costco = transaction("costco", "2026-12-12");
const earls = transaction("earls", "2026-12-10");
const hydro = transaction("hydro", "2026-12-10");

test("a transaction marked cleared keeps its place, as cleared", () => {
  expect(shown(toCheckOff([costco, earls], [hydro]))).toEqual(["costco uncleared", "hydro cleared", "earls uncleared"]);
});

test("one that's not cleared again, as after an undo, is listed once and as it is now", () => {
  expect(shown(toCheckOff([costco, hydro], [hydro]))).toEqual(["costco uncleared", "hydro uncleared"]);
});

const pages = (...all: [RegisterTransaction[], string | null][]) => ({
  pages: all.map(([transactions, nextCursor]): RegisterPage => ({ transactions, nextCursor, total: null })),
});

test("a transaction goes back in its place, on the page that covers its date", () => {
  const data = pages([[costco], "2026-12-12|costco"], [[earls], null]);
  expect(withTransaction(data, hydro).pages.map((p) => shown(p.transactions))).toEqual([
    ["costco uncleared"],
    ["hydro uncleared", "earls uncleared"],
  ]);
  const newest = transaction("zellers", "2026-12-12");
  expect(withTransaction(data, newest).pages.map((p) => p.transactions.length)).toEqual([2, 1]);
});

test("one that's already listed, or older than what's loaded, isn't added", () => {
  const data = pages([[costco, hydro], "2026-12-10|hydro"]);
  expect(withTransaction(data, hydro)).toBe(data);
  expect(withTransaction(data, earls)).toBe(data);
});
