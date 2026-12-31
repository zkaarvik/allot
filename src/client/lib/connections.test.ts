import { describe, expect, test } from "vitest";
import {
  type Connection,
  canSync,
  linkNote,
  notesWithoutRow,
  sourcesByAccount,
  syncAllSummary,
  type SyncRequest,
} from "./connections";

const synced = (inserted: number, error: string | null = null) =>
  ({
    background: false,
    status: error ? "error" : "ok",
    error: error ? { kind: "unavailable", message: error } : null,
    totals: { inserted, posted: 0, matched: 0, removed: 0 },
  }) as unknown as SyncRequest;
const started = { background: true } as unknown as SyncRequest;

describe("syncing every bank", () => {
  test("adds up what's new", () => {
    expect(
      syncAllSummary([
        { institution: "Scotiabank", result: synced(2) },
        { institution: "BMO", result: synced(1) },
      ]),
    ).toEqual({ message: "3 new transactions to approve.", failed: false });
    expect(
      syncAllSummary([
        { institution: "Scotiabank", result: synced(0) },
        { institution: "BMO", result: synced(0) },
      ]),
    ).toEqual({ message: "Nothing new from the banks.", failed: false });
  });

  test("names the banks that didn't sync, once each", () => {
    const results = [
      { institution: "Scotiabank", result: synced(1) },
      { institution: "BMO", result: new Error("No connection") },
      { institution: "BMO", result: synced(0, "Down") },
    ];
    expect(syncAllSummary(results)).toEqual({
      message: "1 new transaction to approve. BMO didn't sync.",
      failed: true,
    });
    expect(syncAllSummary(results.slice(1))).toEqual({ message: "BMO didn't sync.", failed: true });
  });

  test("says when more can come from a sync still running", () => {
    expect(
      syncAllSummary([
        { institution: "Scotiabank", result: started },
        { institution: "BMO", result: synced(0) },
      ]),
    ).toEqual({ message: "More transactions can show up here in a minute or two.", failed: false });
  });

  test("one bank says what its own sync does", () => {
    expect(syncAllSummary([{ institution: "Scotiabank", result: synced(1) }]).message).toBe(
      "Scotiabank: 1 new transaction to approve",
    );
    expect(syncAllSummary([{ institution: "Scotiabank", result: new Error("No connection") }])).toEqual({
      message: "No connection",
      failed: true,
    });
  });
});

describe("a link in the account list", () => {
  const link = (status: Connection["status"]) =>
    ({ institutionName: "TD", status, accounts: [] }) as unknown as Connection;

  test("says nothing while it works, and what to do when it doesn't", () => {
    expect(linkNote(link("ok"))).toBeNull();
    expect(linkNote(link("login_required"))).toEqual({ text: "Sign in again", problem: true });
    expect(linkNote(link("paused"))?.problem).toBe(false);
  });

  test("leaves out of a sync what can't sync", () => {
    expect(
      (["ok", "error", "pending_expiration", "paused", "revoked", "login_required"] as const).filter((s) =>
        canSync(link(s)),
      ),
    ).toEqual(["ok", "error", "pending_expiration"]);
  });

  test("is found by the account it feeds", () => {
    const scotia = {
      ...link("ok"),
      accounts: [
        { name: "Chequing", accountId: "a1" },
        { name: "Visa", accountId: null },
      ],
    } as unknown as Connection;
    const sources = sourcesByAccount([scotia]);
    expect([...sources.keys()]).toEqual(["a1"]);
    expect(sources.get("a1")?.bank.name).toBe("Chequing");
  });
});

describe("notes under the account list", () => {
  const link = (over: object, accountId: string | null = null) =>
    ({
      id: "c1",
      institutionName: "Maple Bank",
      status: "ok",
      newAccountsAt: null,
      accounts: [{ accountId }, { accountId: null }],
      ...over,
    }) as unknown as Connection;

  test("bank accounts that feed nothing aren't mentioned", () => {
    expect(notesWithoutRow([link({}), link({ id: "c2" }, "a1")])).toEqual([]);
  });

  test("a link's problem is there only when no account's row can show it", () => {
    expect(notesWithoutRow([link({ status: "login_required" })])).toEqual([
      { key: "c1", text: "Maple Bank needs you to sign in again before it can sync.", problem: true },
    ]);
    expect(notesWithoutRow([link({ status: "login_required" }, "a1")])).toEqual([]);
  });

  test("a bank's new accounts are there whether or not the link feeds an account", () => {
    const note = { key: "c1", text: "Maple Bank has new accounts.", problem: false };
    expect(notesWithoutRow([link({ newAccountsAt: 1 })])).toEqual([note]);
    expect(notesWithoutRow([link({ newAccountsAt: 1 }, "a1")])).toEqual([note]);
  });
});
