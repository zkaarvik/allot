/** The register's search and filters (product plan §5.3), through the API. Everything is made up. */
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeAll, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { DEV_SEED, seedDevData } from "../devSeed";
import { apiCall, type Json, db } from "../test/api";

const planId = ulid();

const api = (method: string, path: string, body?: unknown) => apiCall(method, `/api/plans/${planId}${path}`, body);
const made = async (path: string, body: unknown) => {
  const res = await api("POST", path, body);
  expect(res.status).toBe(201);
  return res.body.value.id as string;
};

let chequing: string, visa: string, tfsa: string, groceries: string, dining: string, investing: string;

/** The memos of what a query finds, in order; every transaction here has its own memo. */
async function find(query: Record<string, string>) {
  const res = await api("GET", `/transactions?${new URLSearchParams(query).toString()}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.total).toBe(res.body.transactions.length);
  return (res.body.transactions as Json[]).map((t) => t.memo).sort();
}

beforeAll(async () => {
  await seedDevData(db);
  await db.insert(s.plans).values({ id: planId, householdId: DEV_SEED.household.id, name: "Test plan", personName: "Sam" });
  const account = (name: string, kind: string) => made("/accounts", { name, kind, startingBalance: 0, date: "2026-01-01" });
  chequing = await account("Chequing", "chequing");
  visa = await account("Visa", "credit_card");
  tfsa = await account("TFSA", "investment");
  const groupId = await made("/groups", { name: "Everyday" });
  groceries = await made("/categories", { groupId, name: "Groceries" });
  dining = await made("/categories", { groupId, name: "Dining out" });

  investing = await made("/categories", { groupId, name: "Investing" });

  const spend = (memo: string, accountId: string, date: string, payee: string, lines: [string | null, number, string?][], cleared = "uncleared") =>
    made("/transactions", { accountId, date, payee, memo, cleared, lines: lines.map(([categoryId, amount, m]) => ({ categoryId, amount, memo: m })) });
  await spend("weekly", chequing, "2026-03-05", "Save-On-Foods", [[groceries, -4217]], "cleared");
  await spend("100% rye_bread", visa, "2026-03-10", "Cobs", [[groceries, -650]]);
  await spend("split", visa, "2026-04-02", "Costco", [[groceries, -8000], [dining, -1200, "Hot dogs"]]);
  await spend("mystery", chequing, "2026-04-20", "Square", [[null, -4200]]);
  const bank = await spend("bank text", visa, "2026-05-01", "Earls", [[dining, -6000]], "cleared");
  await db.update(s.transactions).set({ payeeRaw: "EARLS KITCHEN 4412", status: "pending" }).where(eq(s.transactions.id, bank));
  const locked = await spend("locked", chequing, "2026-05-02", "Telus", [[dining, -9000]], "cleared");
  await db.update(s.transactions).set({ cleared: "reconciled" }).where(eq(s.transactions.id, locked));
  await made("/transfers", { fromAccountId: chequing, toAccountId: visa, date: "2026-05-03", amount: 30000, memo: "card payment" });
  await made("/transfers", { fromAccountId: chequing, toAccountId: tfsa, date: "2026-05-04", amount: 50000, memo: "saving", categoryId: investing });
  await spend("waiting", chequing, "2026-05-05", "Save-On-Foods", [[groceries, -100]]);
  await db.update(s.transactions).set({ needsReview: true }).where(eq(s.transactions.memo, "waiting"));
});

describe("searching the register", () => {
  it("finds payees, categories, memos, a split's memos and the bank's text, in any case", async () => {
    expect(await find({ search: "SAVE-ON" })).toEqual(["weekly"]);
    expect(await find({ search: "groceries" })).toEqual(["100% rye_bread", "split", "weekly"]);
    expect(await find({ search: "weekly" })).toEqual(["weekly"]);
    expect(await find({ search: "hot dogs" })).toEqual(["split"]);
    expect(await find({ search: "earls kitchen" })).toEqual(["bank text"]);
  });

  it("needs every word, wherever each one is", async () => {
    expect(await find({ search: "costco dining" })).toEqual(["split"]);
    expect(await find({ search: "costco telus" })).toEqual([]);
  });

  it("finds transfers by the other account", async () => {
    expect(await find({ search: "transfer to visa" })).toEqual(["card payment"]);
    expect(await find({ search: "transfer from chequing", accountId: visa })).toEqual(["card payment"]);
  });

  it("finds amounts: exact with cents, any cents without, and one line of a split", async () => {
    expect(await find({ search: "42.17" })).toEqual(["weekly"]);
    expect(await find({ search: "$42" })).toEqual(["mystery", "weekly"]);
    expect(await find({ search: "92.00" })).toEqual(["split"]);
    expect(await find({ search: "12.00" })).toEqual(["split"]);
  });

  it("takes % and _ as they are, and a search longer than D1's LIKE allows", async () => {
    expect(await find({ search: "100%" })).toEqual(["100% rye_bread"]);
    expect(await find({ search: "e_b" })).toEqual(["100% rye_bread"]);
    expect(await find({ search: "x".repeat(100) })).toEqual([]);
    expect((await api("GET", `/transactions?search=${"x".repeat(101)}`)).status).toBe(422);
  });
});

describe("a search with everything set", () => {
  it("stays within D1's 100 bound values", async () => {
    const query = { search: "1.11 2.22 3.33 4.44 5.55 6.66 7.77 8.88", accountId: chequing, categories: `none,${groceries}`, accounts: chequing, from: "2026-01-01", to: "2026-12-31", min: "1", max: "99999", status: "cleared", shared: "to_share", cursor: "2026-12-31|z", through: "2026-01-01|0", limit: "90" };
    expect((await api("GET", `/transactions?${new URLSearchParams(query).toString()}`)).status).toBe(200);
  });
});

describe("filtering the register", () => {
  it("by category, with any line of a split counting once", async () => {
    expect(await find({ categories: groceries })).toEqual(["100% rye_bread", "split", "weekly"]);
    expect(await find({ categories: `${groceries},${dining}` })).toEqual(["100% rye_bread", "bank text", "locked", "split", "weekly"]);
  });

  it("by the category of a transfer to a tracking account", async () => {
    expect(await find({ categories: investing })).toEqual(["saving"]);
  });

  it("by what needs a category, leaving out transfers between budget accounts and tracking accounts' own", async () => {
    const found = await find({ categories: "none" });
    expect(found).toContain("mystery");
    expect(found).not.toContain("card payment");
    const rows = (await api("GET", "/transactions?categories=none")).body.transactions as Json[];
    expect(rows.every((t) => t.accountId !== tfsa)).toBe(true);
  });

  it("by account, dates and amount", async () => {
    expect(await find({ accounts: visa, search: "o" })).toEqual(["100% rye_bread", "bank text", "card payment", "split"]);
    expect(await find({ from: "2026-03-10", to: "2026-04-02" })).toEqual(["100% rye_bread", "split"]);
    expect(await find({ min: "4200", max: "6000" })).toEqual(["bank text", "mystery", "weekly"]);
  });

  it("by status, with reconciled counted as cleared", async () => {
    expect(await find({ status: "pending" })).toEqual(["bank text"]);
    expect(await find({ status: "reconciled" })).toEqual(["locked"]);
    const cleared = await find({ status: "cleared", from: "2026-03-01", max: "20000" });
    expect(cleared).toEqual(["bank text", "locked", "weekly"]);
    expect(await find({ status: "uncleared", categories: groceries })).toEqual(["100% rye_bread", "split"]);
  });

  it("pages through what matches, with the count on the first page only", async () => {
    const first = (await api("GET", `/transactions?categories=${groceries}&limit=2`)).body;
    expect(first).toMatchObject({ total: 3 });
    expect(first.transactions).toHaveLength(2);
    const second = (await api("GET", `/transactions?categories=${groceries}&limit=2&cursor=${encodeURIComponent(first.nextCursor)}`)).body;
    expect(second).toMatchObject({ total: null, nextCursor: null });
    expect(second.transactions.map((t: Json) => t.memo)).toEqual(["weekly"]);
  });

  it("has no count without filters, and leaves out what waits to be approved", async () => {
    const all = (await api("GET", "/transactions?search=%20")).body;
    expect(all.total).toBeNull();
    expect(all.transactions.map((t: Json) => t.memo)).not.toContain("waiting");
  });
});

describe("reading one page again", () => {
  it("stops at the last transaction the page reached, and takes in what was added between", async () => {
    const first = (await api("GET", "/transactions?limit=3")).body;
    const second = (await api("GET", `/transactions?limit=3&cursor=${encodeURIComponent(first.nextCursor)}`)).body;
    const again = (params: string) => api("GET", `/transactions?limit=90&${params}`).then((r) => r.body);
    const ids = (page: Json) => page.transactions.map((t: Json) => t.id);

    const firstAgain = await again(`through=${encodeURIComponent(first.nextCursor)}`);
    expect(ids(firstAgain)).toEqual(ids(first));
    expect(firstAgain.nextCursor).toBeNull();
    const range = `cursor=${encodeURIComponent(first.nextCursor)}&through=${encodeURIComponent(second.nextCursor)}`;
    expect(ids(await again(range))).toEqual(ids(second));

    // On the date the second page starts after, with a newer id: it belongs to the first page.
    const date = first.nextCursor.split("|")[0];
    const added = await api("POST", "/transactions", { accountId: chequing, date, payee: "Added", memo: "added", lines: [{ categoryId: groceries, amount: -5 }] });
    expect(added.body.register).toEqual({ dates: [date], lineIds: [] });
    expect(ids(await again(`through=${encodeURIComponent(first.nextCursor)}`))).toContain(added.body.value.id);
    expect(ids(await again(range))).toEqual(ids(second));
    await api("POST", `/activity/${added.body.activityId}/undo`);
  });
});

// Last, so the lists above don't have its transactions.
describe("searching for accented letters", () => {
  beforeAll(async () => {
    const spend = (memo: string, payee: string) => made("/transactions", { accountId: visa, date: "2026-06-01", payee, memo, lines: [{ categoryId: dining, amount: -500 }] });
    await spend("accents", "CAFÉ MÉTRO");
    await spend("école", "École Élan");
  });

  it("finds accented letters in either case", async () => {
    expect(await find({ search: "café" })).toEqual(["accents"]);
    expect(await find({ search: "Métro CAFÉ" })).toEqual(["accents"]);
    expect(await find({ search: "ÉCOLE élan" })).toEqual(["école"]);
    expect(await find({ search: "é ".repeat(8) })).toEqual(["accents", "école"]);
  });
});
