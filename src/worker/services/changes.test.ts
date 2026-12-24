import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { created, deleted, type RowChange, statementFor, statementsFor, updated } from "./changes";

const db = drizzle(env.DB, { schema: s });

describe("statementFor", () => {
  it("changes a row without reading every row that could point at it", async () => {
    const householdId = ulid();
    const planId = ulid();
    const groupId = ulid();
    const accountId = ulid();
    const lines = 60;
    const category = { id: ulid(), planId, groupId, name: "Groceries" };
    await db.batch([
      db.insert(s.households).values({ id: householdId, name: "Test household" }),
      db.insert(s.plans).values({ id: planId, householdId, name: "Sam's plan", personName: "Sam" }),
      db.insert(s.categoryGroups).values({ id: groupId, planId, name: "Everyday" }),
      db.insert(s.categories).values(category),
      db.insert(s.accounts).values({ id: accountId, planId, name: "Chequing", kind: "chequing", onBudget: true }),
    ]);
    for (let i = 0; i < lines; i++) {
      const transactionId = ulid();
      await db.batch([
        db
          .insert(s.transactions)
          .values({ id: transactionId, planId, accountId, date: "2026-12-01", amount: -100, source: "manual" }),
        db
          .insert(s.transactionLines)
          .values({ id: ulid(), transactionId, planId, categoryId: category.id, amount: -100, month: "2026-12" }),
      ]);
    }

    const before = (await db.query.categories.findFirst())!;
    const [result] = (await db.batch([
      statementFor(db, updated("categories", before, { ...before, name: "Food" })),
    ])) as unknown as [D1Result];

    expect((await db.query.categories.findFirst())?.name).toBe("Food");
    expect(result.meta.rows_read).toBeLessThan(lines);
  });
});

describe("statementsFor", () => {
  const run = (statements: BatchItem<"sqlite">[]) =>
    db.batch(statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]) as unknown as Promise<D1Result[]>;

  /** A plan with `count` bank transactions of one line each, in a category. */
  async function setup(count: number) {
    const [householdId, planId, groupId, accountId, categoryId] = [ulid(), ulid(), ulid(), ulid(), ulid()];
    await db.batch([
      db.insert(s.households).values({ id: householdId, name: "Test household" }),
      db.insert(s.plans).values({ id: planId, householdId, name: "Sam's plan", personName: "Sam" }),
      db.insert(s.categoryGroups).values({ id: groupId, planId, name: "Everyday" }),
      db.insert(s.categories).values({ id: categoryId, planId, groupId, name: "Groceries" }),
      db.insert(s.accounts).values({ id: accountId, planId, name: "Chequing", kind: "chequing", onBudget: true }),
    ]);
    const ids = Array.from({ length: count }, () => ulid());
    for (const id of ids) {
      await db.batch([
        db.insert(s.transactions).values({
          id,
          planId,
          accountId,
          date: "2026-12-01",
          amount: -100,
          source: "bank",
          externalId: `bank-${id}`,
        }),
        db
          .insert(s.transactionLines)
          .values({ id: ulid(), transactionId: id, planId, categoryId, amount: -100, month: "2026-12" }),
      ]);
    }
    const transactions = () =>
      db.select().from(s.transactions).where(eq(s.transactions.planId, planId)).orderBy(s.transactions.id);
    const lines = () =>
      db.select().from(s.transactionLines).where(eq(s.transactionLines.planId, planId)).orderBy(s.transactionLines.id);
    return { planId, transactions, lines };
  }

  it("makes rows that point at each other in few statements, and takes them away again", async () => {
    const { planId, transactions, lines } = await setup(1);
    const [transaction] = await transactions();
    const [line] = await lines();
    // As the services describe them: each payee, transaction and line in turn. Text that looks like JSON stays text.
    const memos = [null, '["1"]', "007", 'a "quote"\nand é 😀'];
    const changes = memos.flatMap((memo, i): RowChange[] => {
      const payee = { id: ulid(), planId, name: `Payee ${i}`, ynabId: null, createdAt: 1, updatedAt: 1 };
      const added = {
        ...transaction!,
        id: ulid(),
        payeeId: payee.id,
        externalId: `new-${i}`,
        memo,
        needsReview: i % 2 === 0,
      };
      return [
        created("payees", payee),
        created("transactions", added),
        created("transaction_lines", { ...line!, id: ulid(), transactionId: added.id }),
      ];
    });
    const before = [await transactions(), await lines()];
    const statements = statementsFor(db, changes);
    expect(statements).toHaveLength(3);
    await run(statements);
    const wanted = changes.flatMap((c) => (c.table === "transactions" ? [c.after!] : []));
    expect((await transactions()).filter((t) => t.id !== transaction!.id)).toEqual(
      wanted.sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
    await run(
      statementsFor(
        db,
        [...changes].reverse().map((c) => deleted(c.table, c.after!)),
      ),
    );
    expect([await transactions(), await lines()]).toEqual(before);
  });

  it("changes many rows without reading the rest of the table", async () => {
    const { transactions, lines } = await setup(120);
    const some = (await transactions()).slice(0, 20);
    const own = (await lines()).filter((l) => some.some((t) => t.id === l.transactionId));
    const changes = some.flatMap((t) => [
      updated("transactions", t, { ...t, updatedAt: 5 }),
      ...own
        .filter((l) => l.transactionId === t.id)
        .map((l) => updated("transaction_lines", l, { ...l, categoryId: null, updatedAt: 5 })),
    ]);
    const statements = statementsFor(db, changes);
    expect(statements).toHaveLength(2);
    for (const result of await run(statements)) expect(result.meta.rows_read).toBeLessThan(100);
    expect((await transactions()).filter((t) => t.updatedAt === 5)).toEqual(some.map((t) => ({ ...t, updatedAt: 5 })));
    expect((await lines()).filter((l) => l.categoryId === null)).toHaveLength(20);
  });

  it("keeps the order where a row hands a unique value to another, or is changed twice", async () => {
    const { transactions } = await setup(3);
    const [a, b, c] = (await transactions()) as [s.Transaction, s.Transaction, s.Transaction];
    await run(
      statementsFor(db, [
        updated("transactions", c, { ...c, memo: "first" }),
        updated("transactions", c, { ...c, cleared: "cleared" }),
        updated("transactions", b, { ...b, externalId: null }),
        updated("transactions", a, { ...a, externalId: b.externalId }),
      ]),
    );
    expect(await transactions()).toEqual([
      { ...a, externalId: b.externalId },
      { ...b, externalId: null },
      { ...c, cleared: "cleared" },
    ]);
  });
});
