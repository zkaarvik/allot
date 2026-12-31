/** The register's search and filters (product plan §5.3), through the API. Everything is made up. */
import { env } from "cloudflare:workers";
import { eq, inArray } from "drizzle-orm";
import { type InferRequestType, parseResponse } from "hono/client";
import { ulid } from "ulid";
import { beforeAll, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { DEV_SEED, seedDevData } from "../devSeed";
import { db, planApi } from "../test/api";
import { readsNoted } from "../test/rowsRead";
import { register } from "./lists";

const planId = ulid();

type Query = NonNullable<InferRequestType<typeof planApi.transactions.$get>["query"]>;
type AccountKind = InferRequestType<typeof planApi.accounts.$post>["json"]["kind"];
type Cleared = InferRequestType<typeof planApi.transactions.$post>["json"]["cleared"];

const param = { planId };
const page = (query: Query) => parseResponse(planApi.transactions.$get({ param, query }));

let chequing: string, visa: string, tfsa: string, groceries: string, dining: string, investing: string;

/** The memos of what a query finds, in order; every transaction here has its own memo. */
async function find(query: Query) {
  const { total, transactions } = await page(query);
  expect(total).toBe(transactions.length);
  return transactions.map((t) => t.memo).sort();
}

beforeAll(async () => {
  await seedDevData(db);
  await db
    .insert(s.plans)
    .values({ id: planId, householdId: DEV_SEED.household.id, name: "Test plan", personName: "Sam" });
  const account = async (name: string, kind: AccountKind) =>
    (
      await parseResponse(
        planApi.accounts.$post({ param, json: { name, kind, startingBalance: 0, date: "2026-01-01" } }),
      )
    ).value.id;
  const category = async (name: string) =>
    (await parseResponse(planApi.categories.$post({ param, json: { groupId, name } }))).value.id;
  chequing = await account("Chequing", "chequing");
  visa = await account("Visa", "credit_card");
  tfsa = await account("TFSA", "investment");
  const groupId = (await parseResponse(planApi.groups.$post({ param, json: { name: "Everyday" } }))).value.id;
  groceries = await category("Groceries");
  dining = await category("Dining out");
  investing = await category("Investing");

  const spend = async (
    memo: string,
    accountId: string,
    date: string,
    payee: string,
    lines: [string | null, number, string?][],
    cleared: Cleared = "uncleared",
  ) =>
    (
      await parseResponse(
        planApi.transactions.$post({
          param,
          json: {
            accountId,
            date,
            payee,
            memo,
            cleared,
            lines: lines.map(([categoryId, amount, m]) => ({ categoryId, amount, memo: m })),
          },
        }),
      )
    ).value.id;
  await spend("weekly", chequing, "2026-03-05", "Save-On-Foods", [[groceries, -4217]], "cleared");
  await spend("100% rye_bread", visa, "2026-03-10", "Cobs", [[groceries, -650]]);
  await spend("split", visa, "2026-04-02", "Costco", [
    [groceries, -8000],
    [dining, -1200, "Hot dogs"],
  ]);
  await spend("mystery", chequing, "2026-04-20", "Square", [[null, -4200]]);
  const bank = await spend("bank text", visa, "2026-05-01", "Earls", [[dining, -6000]], "cleared");
  await db
    .update(s.transactions)
    .set({ payeeRaw: "EARLS KITCHEN 4412", status: "pending" })
    .where(eq(s.transactions.id, bank));
  const locked = await spend("locked", chequing, "2026-05-02", "Telus", [[dining, -9000]], "cleared");
  await db.update(s.transactions).set({ cleared: "reconciled" }).where(eq(s.transactions.id, locked));
  await parseResponse(
    planApi.transfers.$post({
      param,
      json: { fromAccountId: chequing, toAccountId: visa, date: "2026-05-03", amount: 30000, memo: "card payment" },
    }),
  );
  await parseResponse(
    planApi.transfers.$post({
      param,
      json: {
        fromAccountId: chequing,
        toAccountId: tfsa,
        date: "2026-05-04",
        amount: 50000,
        memo: "saving",
        categoryId: investing,
      },
    }),
  );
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
    expect((await planApi.transactions.$get({ param, query: { search: "x".repeat(101) } })).status).toBe(422);
  });
});

describe("a search with everything set", () => {
  it("stays within D1's 100 bound values", async () => {
    const query: Query = {
      search: "1.11 2.22 3.33 4.44 5.55 6.66 7.77 8.88",
      accountId: chequing,
      categories: `none,${groceries}`,
      accounts: chequing,
      from: "2026-01-01",
      to: "2026-12-31",
      min: "1",
      max: "99999",
      status: "cleared",
      shared: "to_share",
      cursor: "2026-12-31|z",
      through: "2026-01-01|0",
      limit: "90",
    };
    expect((await planApi.transactions.$get({ param, query })).status).toBe(200);
  });
});

describe("filtering the register", () => {
  it("by category, with any line of a split counting once", async () => {
    expect(await find({ categories: groceries })).toEqual(["100% rye_bread", "split", "weekly"]);
    expect(await find({ categories: `${groceries},${dining}` })).toEqual([
      "100% rye_bread",
      "bank text",
      "locked",
      "split",
      "weekly",
    ]);
  });

  it("by the category of a transfer to a tracking account", async () => {
    expect(await find({ categories: investing })).toEqual(["saving"]);
  });

  it("by what needs a category, leaving out transfers between budget accounts and tracking accounts' own", async () => {
    const found = await find({ categories: "none" });
    expect(found).toContain("mystery");
    expect(found).not.toContain("card payment");
    const rows = (await page({ categories: "none" })).transactions;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((t) => t.accountId !== tfsa)).toBe(true);
  });

  it("by what needs a category among those to approve too, by the same rule", async () => {
    const add = async (memo: string, accountId: string, categoryId: string | null) => {
      const json = { accountId, date: "2026-05-06", payee: "Square", memo, lines: [{ categoryId, amount: -300 }] };
      return (await parseResponse(planApi.transactions.$post({ param, json }))).value.id;
    };
    const transfer = async (memo: string, toAccountId: string) => {
      const json = { fromAccountId: chequing, toAccountId, date: "2026-05-06", amount: 700, memo };
      const categoryId = toAccountId === tfsa ? investing : undefined;
      await parseResponse(planApi.transfers.$post({ param, json: { ...json, categoryId } }));
      return (await db.select().from(s.transactions).where(eq(s.transactions.memo, memo))).map((t) => t.id);
    };
    const saved = await transfer("new saving", tfsa);
    const ids = [
      await add("new mystery", chequing, null),
      await add("new groceries", chequing, groceries),
      await add("new growth", tfsa, null),
      ...(await transfer("new card payment", visa)),
      ...saved,
    ];
    // As when its category was deleted.
    await db
      .update(s.transactionLines)
      .set({ categoryId: null })
      .where(inArray(s.transactionLines.transactionId, saved));
    await db.update(s.transactions).set({ needsReview: true }).where(inArray(s.transactions.id, ids));
    try {
      const waiting = (query: { needsCategory?: "true"; accountId?: string }) =>
        parseResponse(planApi.approvals.$get({ param, query }));
      const found = await waiting({ needsCategory: "true" });
      expect(found.transactions.map((t) => t.memo).sort()).toEqual(["new mystery", "new saving"]);
      expect(found.transactions.every((t) => t.needsCategory && t.lines.length === 1)).toBe(true);
      expect(found.total).toBe(2);
      expect((await waiting({ needsCategory: "true", accountId: visa })).total).toBe(0);
      const all = await waiting({});
      expect(all.transactions.filter((t) => t.needsCategory)).toHaveLength(2);
      expect(all.total).toBeGreaterThan(2);
    } finally {
      await db.update(s.transactions).set({ deletedAt: 1 }).where(inArray(s.transactions.id, ids));
    }
  });

  it("by account, dates and amount", async () => {
    expect(await find({ accounts: visa, search: "o" })).toEqual([
      "100% rye_bread",
      "bank text",
      "card payment",
      "split",
    ]);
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
    const first = await page({ categories: groceries, limit: "2" });
    expect(first).toMatchObject({ total: 3 });
    expect(first.transactions).toHaveLength(2);
    const second = await page({ categories: groceries, limit: "2", cursor: first.nextCursor! });
    expect(second).toMatchObject({ total: null, nextCursor: null });
    expect(second.transactions.map((t) => t.memo)).toEqual(["weekly"]);
  });

  it("has no count without filters, and leaves out what waits to be approved", async () => {
    const all = await page({ search: " " });
    expect(all.total).toBeNull();
    expect(all.transactions.map((t) => t.memo)).not.toContain("waiting");
  });
});

describe("filtering by shared items to add to a tab, or on one", () => {
  it("finds each plan's own from an index, not every item the two ever shared", async () => {
    const [mine, theirs, pairId, open, closed] = [ulid(), ulid(), ulid(), ulid(), ulid()];
    const householdId = DEV_SEED.household.id;
    await db.insert(s.plans).values([
      { id: mine, householdId, name: "Mine", personName: "Sam" },
      { id: theirs, householdId, name: "Theirs", personName: "Riley" },
    ]);
    await db.insert(s.sharingPairs).values({ id: pairId, householdId, planAId: mine, planBId: theirs });
    await db.insert(s.tabs).values([
      { id: open, sharingPairId: pairId, name: "Now", isDefault: true },
      { id: closed, sharingPairId: pairId, name: "Before", status: "closed" },
    ]);
    // Each plan shared 300: the last 2 are on no tab, the 3 before those are on the open one, and the rest are settled.
    for (const plan of [mine, theirs]) {
      await db
        .insert(s.accounts)
        .values({ id: `${plan}-a`, planId: plan, name: "Visa", kind: "credit_card", onBudget: true });
      const each = "with recursive n(i) as (select 1 union all select i + 1 from n where i < 300)";
      await env.DB.batch([
        env.DB.prepare(
          `insert into transactions (id, plan_id, account_id, date, amount, created_at, updated_at)
          ${each} select ?1 || '-t' || i, ?1, ?1 || '-a', date('2026-01-01', '+' || i || ' days'), -100, 0, 0 from n`,
        ).bind(plan),
        env.DB.prepare(
          `insert into transaction_lines (id, transaction_id, plan_id, amount, month, created_at, updated_at)
          ${each} select ?1 || '-l' || i, ?1 || '-t' || i, ?1, -100, substr(date('2026-01-01', '+' || i || ' days'), 1, 7), 0, 0 from n`,
        ).bind(plan),
        env.DB.prepare(
          `insert into shared_items (id, sharing_pair_id, line_id, payer_plan_id, date, description, original_amount, shared_amount, payer_share_bps, tab_id, created_at, updated_at)
          ${each} select ?1 || '-s' || i, ?2, ?1 || '-l' || i, ?1, date('2026-01-01', '+' || i || ' days'), 'Shared', 100, 100, 5000,
            case when i > 298 then null when i > 295 then ?3 else ?4 end, 0, 0 from n`,
        ).bind(plan, pairId, open, closed),
      ]);
    }

    for (const plan of [mine, theirs]) {
      for (const [shared, expected] of [
        ["to_share", [300, 299]],
        ["on_tab", [298, 297, 296]],
      ] as const) {
        const noted = readsNoted();
        const found = await register(noted.db, plan, { shared, limit: 50 });
        expect(found.transactions.map((t) => t.id)).toEqual(expected.map((i) => `${plan}-t${i}`));
        expect(found.total).toBe(expected.length);
        const [read] = noted.of("transactions");
        expect(read).toBeGreaterThan(0);
        expect(read).toBeLessThan(50);
      }
      expect((await register(db, plan, { shared: "settled", limit: 50 })).total).toBe(295);
    }
  });
});

describe("filtering every account by not cleared", () => {
  it("finds each plan's own from an index, not the whole history", async () => {
    const [mine, theirs] = [ulid(), ulid()];
    const householdId = DEV_SEED.household.id;
    await db.insert(s.plans).values([
      { id: mine, householdId, name: "Mine", personName: "Sam" },
      { id: theirs, householdId, name: "Theirs", personName: "Riley" },
    ]);
    // Each plan has 300 in 3 accounts, one a day. The last of each account isn't cleared, nor is an early one.
    for (const plan of [mine, theirs]) {
      await db.insert(s.accounts).values(
        [0, 1, 2].map((n) => ({
          id: `${plan}-a${n}`,
          planId: plan,
          name: `Account ${n}`,
          kind: "chequing" as const,
          onBudget: true,
        })),
      );
      await env.DB.prepare(
        `insert into transactions (id, plan_id, account_id, date, amount, cleared, created_at, updated_at)
        with recursive n(i) as (select 1 union all select i + 1 from n where i < 300)
        select ?1 || '-t' || i, ?1, ?1 || '-a' || (i % 3), date('2026-01-01', '+' || i || ' days'), -100,
          case when i > 297 or i = 5 then 'uncleared' when i > 290 then 'cleared' else 'reconciled' end, 0, 0 from n`,
      )
        .bind(plan)
        .run();
    }

    for (const plan of [mine, theirs]) {
      const noted = readsNoted();
      const first = await register(noted.db, plan, { status: "uncleared", limit: 3 });
      expect(first.transactions.map((t) => t.id)).toEqual([`${plan}-t300`, `${plan}-t299`, `${plan}-t298`]);
      expect(first.total).toBe(4);
      const second = await register(noted.db, plan, { status: "uncleared", limit: 3, cursor: first.nextCursor! });
      expect(second.transactions.map((t) => t.id)).toEqual([`${plan}-t5`]);
      const reads = noted.of("transactions");
      expect(reads).toHaveLength(2);
      for (const read of reads) {
        expect(read).toBeGreaterThan(0);
        expect(read).toBeLessThan(50);
      }
    }
  });
});

describe("filtering by pending", () => {
  it("finds each plan's own from an index, whether cleared or not, in every account or some", async () => {
    const [mine, theirs] = [ulid(), ulid()];
    const householdId = DEV_SEED.household.id;
    await db.insert(s.plans).values([
      { id: mine, householdId, name: "Mine", personName: "Sam" },
      { id: theirs, householdId, name: "Theirs", personName: "Riley" },
    ]);
    // Each plan has 300 in 3 accounts, one a day. Pending are the last of each account, one of them cleared, and an
    // early one that's reconciled.
    for (const plan of [mine, theirs]) {
      await db.insert(s.accounts).values(
        [0, 1, 2].map((n) => ({
          id: `${plan}-a${n}`,
          planId: plan,
          name: `Account ${n}`,
          kind: "chequing" as const,
          onBudget: true,
        })),
      );
      await env.DB.prepare(
        `insert into transactions (id, plan_id, account_id, date, amount, status, cleared, created_at, updated_at)
        with recursive n(i) as (select 1 union all select i + 1 from n where i < 300)
        select ?1 || '-t' || i, ?1, ?1 || '-a' || (i % 3), date('2026-01-01', '+' || i || ' days'), -100,
          case when i > 297 or i = 5 then 'pending' else 'posted' end,
          case when i > 298 then 'uncleared' when i = 298 then 'cleared' else 'reconciled' end, 0, 0 from n`,
      )
        .bind(plan)
        .run();
    }

    for (const plan of [mine, theirs]) {
      const noted = readsNoted();
      const found = async (options: Partial<Parameters<typeof register>[2]>) => {
        const { transactions, ...rest } = await register(noted.db, plan, { status: "pending", limit: 3, ...options });
        return { ...rest, days: transactions.map((t) => Number(t.id.split("-t")[1])) };
      };
      const first = await found({});
      expect(first).toMatchObject({ days: [300, 299, 298], total: 4 });
      expect((await found({ cursor: first.nextCursor! })).days).toEqual([5]);
      expect(await found({ accountId: `${plan}-a2` })).toMatchObject({ days: [299, 5], total: 2 });
      expect(await found({ accounts: [`${plan}-a0`, `${plan}-a1`] })).toMatchObject({ days: [300, 298], total: 2 });
      const reads = noted.of("transactions");
      expect(reads).toHaveLength(4);
      for (const read of reads) {
        expect(read).toBeGreaterThan(0);
        expect(read).toBeLessThan(50);
      }
    }
  });
});

describe("reading one page again", () => {
  it("stops at the last transaction the page reached, and takes in what was added between", async () => {
    const first = await page({ limit: "3" });
    const second = await page({ limit: "3", cursor: first.nextCursor! });
    const again = (query: Query) => page({ limit: "90", ...query });
    const ids = (found: typeof first) => found.transactions.map((t) => t.id);

    const firstAgain = await again({ through: first.nextCursor! });
    expect(ids(firstAgain)).toEqual(ids(first));
    expect(firstAgain.nextCursor).toBeNull();
    const range = { cursor: first.nextCursor!, through: second.nextCursor! };
    expect(ids(await again(range))).toEqual(ids(second));

    // On the date the second page starts after, with a newer id: it belongs to the first page.
    const date = first.nextCursor!.split("|")[0]!;
    const added = await parseResponse(
      planApi.transactions.$post({
        param,
        json: {
          accountId: chequing,
          date,
          payee: "Added",
          memo: "added",
          lines: [{ categoryId: groceries, amount: -5 }],
        },
      }),
    );
    expect(added.register).toEqual({ dates: [date], lineIds: [] });
    expect(ids(await again({ through: first.nextCursor! }))).toContain(added.value.id);
    expect(ids(await again(range))).toEqual(ids(second));
    await parseResponse(
      planApi.activity[":activityId"].undo.$post({ param: { planId, activityId: added.activityId } }),
    );
  });
});

// Last, so the lists above don't have its transactions.
describe("searching for accented letters", () => {
  beforeAll(async () => {
    const spend = (memo: string, payee: string) =>
      parseResponse(
        planApi.transactions.$post({
          param,
          json: { accountId: visa, date: "2026-06-01", payee, memo, lines: [{ categoryId: dining, amount: -500 }] },
        }),
      );
    await spend("accents", "CAFÉ MÉTRO");
    await spend("école", "École Élan");
  });

  it("finds the same with accents or without, in either case", async () => {
    expect(await find({ search: "café" })).toEqual(["accents"]);
    expect(await find({ search: "Métro CAFÉ" })).toEqual(["accents"]);
    expect(await find({ search: "ÉCOLE élan" })).toEqual(["école"]);
    for (const search of ["cafe", "café", "CAFE", "Cafè metro"]) expect(await find({ search })).toEqual(["accents"]);
    expect(await find({ search: "ecole elan" })).toEqual(["école"]);
    // An accent that's typed doesn't have to be there either.
    expect(await find({ search: "Côstco" })).toEqual(["split"]);
  });

  it("finds accents in memos, categories and the bank's text too", async () => {
    // The memo is "école", and the payee "École Élan".
    await db.update(s.transactions).set({ payeeRaw: "DÉPANNEUR Nº 5" }).where(eq(s.transactions.memo, "école"));
    expect(await find({ search: "depanneur" })).toEqual(["école"]);
    await db.update(s.categories).set({ name: "Épicerie" }).where(eq(s.categories.id, groceries));
    expect(await find({ search: "epicerie costco" })).toEqual(["split"]);
    await db.update(s.categories).set({ name: "Groceries" }).where(eq(s.categories.id, groceries));
  });

  it("finds other letters in either case", async () => {
    await db.update(s.transactions).set({ payeeRaw: "SMØRREBRØD" }).where(eq(s.transactions.memo, "accents"));
    expect(await find({ search: "smørrebrød" })).toEqual(["accents"]);
  });

  it("takes eight words with every letter that can have an accent, within D1's limits", async () => {
    expect(await find({ search: "zyuotsrnæ ".repeat(8) })).toEqual([]);
    expect(await find({ search: "é ".repeat(8), from: "2026-06-01" })).toEqual(["accents", "école"]);
  });
});
