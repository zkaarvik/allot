import { describe, expect, it } from "vitest";
import type * as s from "../../db/schema";
import { created, deleted, updated } from "./changes";
import { registerTouch } from "./registerTouch";

const txn = (id: string, date: string, more: Partial<s.Transaction> = {}) =>
  ({ id, date, accountId: "a1", transferTransactionId: null, ...more }) as s.Transaction;
const line = (id: string, transactionId: string) => ({ id, transactionId }) as s.TransactionLine;
const item = (lineId: string) => ({ id: "i1", lineId }) as s.SharedItem;

describe("registerTouch", () => {
  it("gives a transaction's dates before and after", () => {
    expect(
      registerTouch([
        updated("transactions", txn("t1", "2026-01-05"), txn("t1", "2026-03-01")),
        created("transaction_lines", line("l1", "t1")),
      ]),
    ).toEqual({
      dates: ["2026-01-05", "2026-03-01"],
      lineIds: [],
    });
  });

  it("gives the line of a shared item", () => {
    expect(registerTouch([created("shared_items", item("l1"))])).toEqual({ dates: [], lineIds: ["l1"] });
    expect(registerTouch([deleted("shared_items", item("l1"))])).toEqual({ dates: [], lineIds: ["l1"] });
  });

  it("touches nothing when money is assigned", () => {
    expect(registerTouch([created("assignments", {} as never)])).toEqual({ dates: [], lineIds: [] });
  });

  it("can't tell for a line on its own, a renamed payee or a tab that changed", () => {
    expect(registerTouch([updated("transaction_lines", line("l1", "t1"), line("l1", "t1"))])).toBeNull();
    expect(registerTouch([updated("payees", {} as never, {} as never)])).toBeNull();
    expect(registerTouch([updated("tabs", {} as s.Tab, {} as s.Tab)])).toBeNull();
  });

  it("can't tell for a transfer whose other side shows the change and isn't in it", () => {
    const side = (more: Partial<s.Transaction> = {}) =>
      txn("t1", "2026-01-05", { transferTransactionId: "t2", ...more });
    const lineChange = updated("transaction_lines", line("l1", "t1"), line("l1", "t1"));
    expect(registerTouch([updated("transactions", side(), side()), lineChange])).toBeNull();
    // Clearing one side doesn't show on the other.
    expect(registerTouch([updated("transactions", side(), side({ cleared: "cleared" }))])).toEqual({
      dates: ["2026-01-05"],
      lineIds: [],
    });
    const both = [
      updated("transactions", side(), side()),
      lineChange,
      updated("transactions", txn("t2", "2026-01-07"), txn("t2", "2026-01-07")),
    ];
    expect(registerTouch(both)).toEqual({ dates: ["2026-01-05", "2026-01-07"], lineIds: [] });
  });

  it("gives up on a great many dates", () => {
    expect(
      registerTouch(Array.from({ length: 101 }, (_, i) => created("transactions", txn(`t${i}`, `d${i}`)))),
    ).toBeNull();
  });
});
