/** The stored account balances and "Needs a category" counts, which every write keeps right (technical design §6.2). */
import { applyD1Migrations, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { isEmptyMonth, rebuild } from "../../domain/budget";
import { addDays } from "../../domain/dates";
import { cents } from "../../domain/money";
import { accountList, accountListQuery, lastCategory, register } from "../queries/lists";
import { monthView } from "../queries/month";
import { approvals } from "../queries/approvals";
import { spendingRows } from "../queries/reports";
import { settleView } from "../queries/settle";
import { createAccount } from "./accounts";
import { assign, assignMany, moveMoney } from "./assign";
import { bulkEdit } from "./bulk";
import { createCategory, createGroup } from "./categories";
import { createPair } from "./sharing";
import { reconcile } from "./reconcile";
import { rebuildStatements } from "./totals";
import { createTransaction, createTransfer, deleteTransaction, setCleared, updateTransaction } from "./transactions";
import { redoActivity, undoActivity } from "./undo";
import type { WriteContext } from "./write";

const db = drizzle(env.DB, { schema: s });
const NOW = Date.UTC(2026, 11, 15, 21);
const DECEMBER = "2026-12";

/** A plan with chequing ($1,000.00), a card and a category (made-up data). */
async function setup() {
  const householdId = ulid();
  const planId = ulid();
  const user: s.User = {
    id: ulid(),
    householdId,
    email: `${ulid().toLowerCase()}@allot.test`,
    name: "Sam",
    defaultPlanId: planId,
    createdAt: NOW,
    updatedAt: NOW,
  };
  await db.batch([
    db.insert(s.households).values({ id: householdId, name: "Test household" }),
    db.insert(s.plans).values({ id: planId, householdId, name: "Sam's plan", personName: "Sam" }),
    db.insert(s.users).values(user),
  ]);
  let now = NOW;
  const ctx = (): WriteContext => ({ db, user, planId, now: ++now });
  const group = (await createGroup(ctx(), { name: "Everyday" })).value;
  const groceries = (await createCategory(ctx(), { groupId: group.id, name: "Groceries" })).value.id;
  const chequing = (
    await createAccount(ctx(), {
      name: "Chequing",
      kind: "chequing",
      startingBalance: cents(100_000),
      date: "2026-11-01",
    })
  ).value.id;
  const card = (
    await createAccount(ctx(), { name: "Card", kind: "credit_card", startingBalance: cents(0), date: "2026-11-01" })
  ).value.id;
  /** The stored figures, checked against the transactions. */
  const figures = async (accountId: string) => {
    expect(await rebuildStatements(db, planId, DECEMBER)).toHaveLength(0);
    const { balance, clearedBalance, toApprove } = (await accountList(db, planId)).find((a) => a.id === accountId)!;
    return [balance, clearedBalance, toApprove];
  };
  const needCategory = async () => (await monthView(db, planId, DECEMBER, DECEMBER)).needCategory;
  return { ctx, user, planId, chequing, card, groceries, figures, needCategory };
}

describe("stored account balances", () => {
  it("follow adding, changing, moving, clearing, deleting and undoing", async () => {
    const { ctx, chequing, card, groceries, figures } = await setup();
    expect(await figures(chequing)).toEqual([100_000, 100_000, 0]);

    const added = await createTransaction(ctx(), {
      accountId: chequing,
      date: "2026-12-05",
      lines: [{ categoryId: groceries, amount: cents(-2_500) }],
    });
    const id = added.value.id;
    expect(await figures(chequing)).toEqual([97_500, 100_000, 0]);
    await setCleared(ctx(), id, true);
    expect(await figures(chequing)).toEqual([97_500, 97_500, 0]);

    const moved = await updateTransaction(ctx(), id, {
      accountId: card,
      date: "2026-12-05",
      lines: [{ categoryId: groceries, amount: cents(-3_000) }],
    });
    expect((await figures(chequing))[0]).toBe(100_000);
    expect((await figures(card))[0]).toBe(-3_000);
    await undoActivity(ctx(), moved.activityId);
    expect(await figures(chequing)).toEqual([97_500, 97_500, 0]);
    expect(await figures(card)).toEqual([0, 0, 0]);

    await createTransfer(ctx(), {
      fromAccountId: chequing,
      toAccountId: card,
      date: "2026-12-06",
      amount: cents(1_000),
    });
    expect((await figures(chequing))[0]).toBe(96_500);
    expect((await figures(card))[0]).toBe(1_000);
    await deleteTransaction(ctx(), id);
    expect(await figures(chequing)).toEqual([99_000, 100_000, 0]);
  });

  it("follow a bulk edit, a reconciliation and its undo", async () => {
    const { ctx, chequing, groceries, figures } = await setup();
    const ids: string[] = [];
    for (const amount of [-100, -200, -300])
      ids.push(
        (
          await createTransaction(ctx(), {
            accountId: chequing,
            date: "2026-12-05",
            lines: [{ categoryId: groceries, amount: cents(amount) }],
          })
        ).value.id,
      );
    await bulkEdit(ctx(), { transactionIds: ids.slice(0, 2), change: { kind: "cleared", cleared: true } });
    expect(await figures(chequing)).toEqual([99_400, 99_700, 0]);
    const done = await reconcile(ctx(), chequing, {
      balance: cents(99_650),
      clearedBalance: cents(99_700),
      adjust: true,
    });
    expect(await figures(chequing)).toEqual([99_350, 99_650, 0]);
    await undoActivity(ctx(), done.activityId);
    expect(await figures(chequing)).toEqual([99_400, 99_700, 0]);
  });

  it("go when adding their account is undone", async () => {
    const { ctx, planId, figures, chequing } = await setup();
    const added = await createAccount(ctx(), {
      name: "Savings",
      kind: "savings",
      startingBalance: cents(500),
      date: "2026-12-01",
    });
    expect((await figures(added.value.id))[0]).toBe(500);
    await undoActivity(ctx(), added.activityId);
    expect((await accountList(db, planId)).map((a) => a.name)).not.toContain("Savings");
    expect(
      await db.query.accountTotals.findFirst({ where: eq(s.accountTotals.accountId, added.value.id) }),
    ).toBeUndefined();
    expect((await figures(chequing))[0]).toBe(100_000);
  });

  it("are put right by a rebuild, which changes nothing once they are", async () => {
    const { planId, chequing, card, figures } = await setup();
    await db.update(s.accountTotals).set({ balance: 1, toApprove: 9 }).where(eq(s.accountTotals.accountId, chequing));
    await db.delete(s.accountTotals).where(eq(s.accountTotals.accountId, card));
    const statements = await rebuildStatements(db, planId, DECEMBER);
    expect(statements).toHaveLength(1);
    await db.batch(statements as [(typeof statements)[number]]);
    expect(await figures(chequing)).toEqual([100_000, 100_000, 0]);
  });

  it("are read without reading the transactions, as is what needs a category", async () => {
    const { planId, chequing } = await setup();
    const rows = Array.from({ length: 300 }, () => ({
      id: ulid(),
      planId,
      accountId: chequing,
      date: "2026-12-05",
      amount: -100,
      source: "manual" as const,
    }));
    for (let i = 0; i < rows.length; i += 6) await db.insert(s.transactions).values(rows.slice(i, i + 6));
    let read = 0;
    const counting = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch")
          return async (list: D1PreparedStatement[]) => {
            const all = await target.batch(list);
            for (const r of all) read += r.meta.rows_read;
            return all;
          };
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const counted = drizzle(counting, { schema: s });
    // The list on its own, with its rows counted, then the month, which reads in a batch.
    const { sql: text, params } = accountListQuery(db, planId).toSQL();
    read += (
      await env.DB.prepare(text)
        .bind(...params)
        .run()
    ).meta.rows_read;
    await monthView(counted, planId, DECEMBER, DECEMBER);
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(150);
  });
});

describe("the stored count of transactions that need a category", () => {
  it("counts each transaction once in every month, but not transfers", async () => {
    const { ctx, chequing, card, groceries, needCategory, figures } = await setup();
    const split = await createTransaction(ctx(), {
      accountId: chequing,
      date: "2026-11-05",
      lines: [
        { categoryId: null, amount: cents(-500) },
        { categoryId: null, amount: cents(-700) },
      ],
    });
    await createTransaction(ctx(), {
      accountId: card,
      date: "2026-12-05",
      lines: [{ categoryId: null, amount: cents(-100) }],
    });
    await createTransfer(ctx(), {
      fromAccountId: chequing,
      toAccountId: card,
      date: "2026-12-06",
      amount: cents(1_000),
    });
    expect(await needCategory()).toEqual({ count: 2, total: -1_300 });
    await bulkEdit(ctx(), { transactionIds: [split.value.id], change: { kind: "delete" } });
    expect(await needCategory()).toEqual({ count: 1, total: -100 });
    await createTransaction(ctx(), {
      accountId: card,
      date: "2026-12-07",
      lines: [{ categoryId: groceries, amount: cents(-100) }],
    });
    expect(await needCategory()).toEqual({ count: 1, total: -100 });
    await figures(card);
  });
});

describe("the stored months", () => {
  /** What the engine makes of every line, one by one, without the sums D1 adds up for the Worker. */
  async function fromEveryLine(planId: string, firstStored: string) {
    const [accounts, categories, lines, assignments] = await Promise.all([
      db.select().from(s.accounts).where(eq(s.accounts.planId, planId)),
      db.select().from(s.categories).where(eq(s.categories.planId, planId)),
      db
        .select()
        .from(s.transactionLines)
        .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
        .where(eq(s.transactionLines.planId, planId)),
      db.select().from(s.assignments).where(eq(s.assignments.planId, planId)),
    ]);
    const accountOf = new Map(lines.map(({ transactions: t }) => [t.id, t.accountId]));
    const onBudget = (id: string) => accounts.find((a) => a.id === accountOf.get(id))?.onBudget;
    return rebuild(
      {
        accounts,
        categories,
        lines: lines
          .filter((r) => r.transactions.deletedAt === null)
          .map(({ transactions: t, transaction_lines: l }) => ({
            transactionId: t.id,
            accountId: t.accountId,
            categoryId: l.categoryId,
            month: l.month,
            amount: cents(l.amount),
            betweenBudgetAccounts: Boolean(
              onBudget(t.id) && t.transferTransactionId && onBudget(t.transferTransactionId),
            ),
          })),
        assignments: assignments.map((a) => ({ ...a, amount: cents(a.amount) })),
      },
      DECEMBER,
      // Stored months stay when they're emptied.
      firstStored,
    );
  }

  it("are what every line adds up to after edits to old months, in one category or several", async () => {
    const { ctx, planId, chequing, card, groceries } = await setup();
    const groupId = (await db.query.categoryGroups.findFirst({ where: eq(s.categoryGroups.planId, planId) }))!.id;
    const dining = (await createCategory(ctx(), { groupId, name: "Dining out" })).value.id;
    const tracking = (
      await createAccount(ctx(), { name: "TFSA", kind: "investment", startingBalance: cents(0), date: "2026-01-01" })
    ).value.id;
    const check = async () => {
      const plan = await db
        .select()
        .from(s.planMonths)
        .where(eq(s.planMonths.planId, planId))
        .orderBy(s.planMonths.month);
      const state = await fromEveryLine(planId, plan[0]!.month);
      const months = await db.select().from(s.categoryMonths).where(eq(s.categoryMonths.planId, planId));
      const order = (rows: { month: string; categoryId: string }[]) =>
        rows.map((r) => ({ ...r, planId })).sort((a, b) => (a.month + a.categoryId < b.month + b.categoryId ? -1 : 1));
      expect(order(months)).toEqual(order(state.categoryMonths.filter((r) => !isEmptyMonth(r))));
      expect(plan).toEqual(state.planMonths.map((p) => ({ ...p, planId })));
    };
    const spend = async (date: string, categoryId: string | null, amount: number, accountId = chequing) =>
      (await createTransaction(ctx(), { accountId, date, lines: [{ categoryId, amount: cents(amount) }] })).value.id;

    const old = await spend("2026-02-10", groceries, -4_000);
    await assign(ctx(), { month: "2026-02", categoryId: groceries, amount: cents(3_000) });
    await assign(ctx(), { month: "2026-03", categoryId: dining, amount: cents(9_000) });
    await spend("2026-04-10", dining, -12_000, card);
    const waiting = await spend("2026-03-05", null, -700);
    await check();
    // Moving it to another category, then giving the other one a category, alters both categories.
    await updateTransaction(ctx(), old, {
      accountId: chequing,
      date: "2026-02-10",
      lines: [{ categoryId: dining, amount: cents(-4_000) }],
    });
    await check();
    await updateTransaction(ctx(), waiting, {
      accountId: chequing,
      date: "2026-03-05",
      lines: [
        { categoryId: groceries, amount: cents(-300) },
        { categoryId: dining, amount: cents(-400) },
      ],
    });
    await check();
    // Out of the budget, to another month, and gone: its category had it before, not after.
    await updateTransaction(ctx(), waiting, {
      accountId: tracking,
      date: "2026-03-05",
      lines: [{ categoryId: null, amount: cents(-700) }],
    });
    await check();
    await updateTransaction(ctx(), old, {
      accountId: chequing,
      date: "2026-06-10",
      lines: [{ categoryId: dining, amount: cents(-4_000) }],
    });
    await check();
    const deleted = await deleteTransaction(ctx(), old);
    await check();
    await undoActivity(ctx(), deleted.activityId);
    await assign(ctx(), { month: "2026-02", categoryId: groceries, amount: cents(0) });
    await check();
  });
});

describe("months ahead", () => {
  const storedMonths = async (planId: string) => {
    const plan = await db
      .select({ month: s.planMonths.month })
      .from(s.planMonths)
      .where(eq(s.planMonths.planId, planId))
      .orderBy(s.planMonths.month);
    const categories = await db
      .select({ month: s.categoryMonths.month })
      .from(s.categoryMonths)
      .where(eq(s.categoryMonths.planId, planId));
    const last = plan.at(-1)!.month;
    // No category's month is left behind by the plan's.
    expect(categories.filter((c) => c.month > last)).toEqual([]);
    return { last, count: plan.length };
  };
  /** The plan with a second category that has money, which every stored month carries. */
  async function ahead() {
    const plan = await setup();
    const { ctx, planId, groceries } = plan;
    const groupId = (await db.query.categoryGroups.findFirst({ where: eq(s.categoryGroups.planId, planId) }))!.id;
    const dining = (await createCategory(ctx(), { groupId, name: "Dining out" })).value.id;
    await assign(ctx(), { month: DECEMBER, categoryId: dining, amount: cents(9_000) });
    await assign(ctx(), { month: DECEMBER, categoryId: groceries, amount: cents(5_000) });
    const right = async () => expect(await rebuildStatements(db, planId, DECEMBER)).toHaveLength(0);
    /** An assignment made before there was a limit. */
    const assignedBefore = async (month: string, categoryId: string, amount: number) => {
      await db.insert(s.assignments).values({ planId, month, categoryId, amount });
      await db.batch(
        (await rebuildStatements(db, planId, DECEMBER)) as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
      );
    };
    return { ...plan, dining, right, assignedBefore };
  }

  it("are stored up to the last assignment, and go when it's undone", async () => {
    const { ctx, user, planId, groceries, right } = await ahead();
    const before = await storedMonths(planId);
    expect(before.last).toBe(DECEMBER);
    const far = await assign(ctx(), { month: "2027-12", categoryId: groceries, amount: cents(100) });
    expect((await storedMonths(planId)).last).toBe("2027-12");
    const near = await assign(ctx(), { month: "2027-03", categoryId: groceries, amount: cents(100) });
    await right();
    await undoActivity(ctx(), far.activityId);
    expect((await storedMonths(planId)).last).toBe("2027-03");
    await right();
    await undoActivity(ctx(), near.activityId);
    expect(await storedMonths(planId)).toEqual(before);
    await right();
    await redoActivity({ db, user, now: ctx().now! }, far.activityId);
    expect((await storedMonths(planId)).last).toBe("2027-12");
    await right();
  });

  it("follow transactions that affect the plan, not transfers or ones in tracking accounts", async () => {
    const { ctx, planId, chequing, card, groceries, right } = await ahead();
    const tracking = (
      await createAccount(ctx(), { name: "TFSA", kind: "investment", startingBalance: cents(0), date: "2026-12-01" })
    ).value.id;
    const spend = async (accountId: string, date: string, categoryId: string | null) =>
      (await createTransaction(ctx(), { accountId, date, lines: [{ categoryId, amount: cents(-100) }] })).value.id;
    const later = await spend(chequing, "2027-02-05", groceries);
    expect((await storedMonths(planId)).last).toBe("2027-02");
    await spend(tracking, "2027-04-05", null);
    await createTransfer(ctx(), { fromAccountId: chequing, toAccountId: card, date: "2027-05-05", amount: cents(100) });
    expect((await storedMonths(planId)).last).toBe("2027-02");
    await right();
    // A change to another month and category leaves it.
    await assign(ctx(), { month: DECEMBER, categoryId: groceries, amount: cents(6_000) });
    expect((await storedMonths(planId)).last).toBe("2027-02");
    await updateTransaction(ctx(), later, {
      accountId: chequing,
      date: "2027-01-05",
      lines: [{ categoryId: null, amount: cents(-100) }],
    });
    expect((await storedMonths(planId)).last).toBe("2027-01");
    await right();
    await deleteTransaction(ctx(), later);
    expect((await storedMonths(planId)).last).toBe(DECEMBER);
    await right();
  });

  it("stored without need go at the next change, whichever category it's in", async () => {
    const { ctx, planId, groceries, right, assignedBefore } = await ahead();
    await assignedBefore("2036-12", groceries, 100);
    await db.delete(s.assignments).where(eq(s.assignments.month, "2036-12"));
    expect((await storedMonths(planId)).last).toBe("2036-12");
    await assign(ctx(), { month: DECEMBER, categoryId: groceries, amount: cents(5_500) });
    expect((await storedMonths(planId)).last).toBe(DECEMBER);
    await right();
  });

  it("equal a rebuild after any mix of changes", async () => {
    const { ctx, planId, chequing, groceries, dining, right } = await ahead();
    // The same mix every time: a small generator with a fixed seed.
    let seed = 7;
    const pick = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const months = ["2026-11", DECEMBER, "2027-01", "2027-04", "2027-08", "2027-12"];
    const made: string[] = [];
    for (let i = 0; i < 40; i++) {
      const month = months[pick(months.length)]!;
      const categoryId = [groceries, dining][pick(2)]!;
      const what = pick(4);
      if (what === 0) {
        const lines = [{ categoryId: pick(3) ? categoryId : null, amount: cents(pick(9_000) - 6_000) }];
        made.push((await createTransaction(ctx(), { accountId: chequing, date: `${month}-10`, lines })).activityId);
      } else if (what === 1 && made.length > 0) await undoActivity(ctx(), made.pop()!).catch(() => {});
      else {
        const amount = cents(pick(2) ? 0 : pick(9_000));
        made.push((await assign(ctx(), { month, categoryId, amount })).activityId);
      }
      await right();
      const rows = await db.select().from(s.assignments).where(eq(s.assignments.planId, planId));
      expect((await storedMonths(planId)).last >= rows.reduce((m, r) => (r.month > m ? r.month : m), DECEMBER)).toBe(
        true,
      );
    }
  });

  it("past a year can't be assigned more, only less", async () => {
    const { ctx, user, planId, groceries, dining, right, assignedBefore } = await ahead();
    const month = "2028-01";
    const refused = {
      code: "month_too_far",
      message: "Money can be assigned up to a year ahead, to December 2027.",
    };
    const set = (amount: number, categoryId = groceries) => assign(ctx(), { month, categoryId, amount: cents(amount) });
    await assign(ctx(), { month: "2027-12", categoryId: groceries, amount: cents(100) });
    await expect(set(100)).rejects.toMatchObject(refused);
    await expect(set(-100)).rejects.toMatchObject(refused);
    await expect(
      assignMany(ctx(), { month, amounts: [{ categoryId: dining, amount: cents(100) }], reason: "targets" }),
    ).rejects.toMatchObject(refused);

    await assignedBefore(month, groceries, 500);
    await expect(set(600)).rejects.toMatchObject(refused);
    await expect(set(-1)).rejects.toMatchObject(refused);
    await expect(
      moveMoney(ctx(), { fromCategoryId: groceries, toCategoryId: dining, month, amount: cents(100) }),
    ).rejects.toMatchObject(refused);
    await set(300);
    const removed = await set(0);
    expect((await storedMonths(planId)).last).toBe("2027-12");
    // Undo and redo aren't limited.
    await undoActivity(ctx(), removed.activityId);
    expect((await storedMonths(planId)).last).toBe(month);
    await redoActivity({ db, user, now: ctx().now! }, removed.activityId);
    expect((await storedMonths(planId)).last).toBe("2027-12");
    await right();
  });
});

describe("rows read", () => {
  // Some reads go through every plan's categories, so plans left by the tests before would count too.
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  /** D1, adding up the rows every query reads, and a plan with 300 transactions in 2020 besides. */
  async function measured() {
    const plan = await setup();
    const { planId, chequing, groceries } = plan;
    const ids = Array.from({ length: 300 }, () => ulid());
    for (let i = 0; i < ids.length; i += 6) {
      const part = ids.slice(i, i + 6);
      await db.batch([
        db
          .insert(s.transactions)
          .values(part.map((id) => ({ id, planId, accountId: chequing, date: "2020-01-05", amount: -100 }))),
        db.insert(s.transactionLines).values(
          part.map((id) => ({
            id: ulid(),
            transactionId: id,
            planId,
            categoryId: groceries,
            amount: -100,
            month: "2020-01",
          })),
        ),
      ]);
    }
    await db.batch((await rebuildStatements(db, planId, DECEMBER)) as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
    const rows = { read: 0 };
    const count = <R extends D1Result>(result: R) => {
      rows.read += result.meta.rows_read;
      return result;
    };
    const statement = (of: D1PreparedStatement): D1PreparedStatement =>
      new Proxy(of, {
        get(target, key) {
          if (key === "bind") return (...values: unknown[]) => statement(target.bind(...values));
          if (key === "all" || key === "run") return async () => count(await target.all());
          // The answer's columns can share a name, so it's asked for as it is, and once more to count.
          if (key === "raw")
            return async () => {
              count(await target.all());
              return target.raw();
            };
          if (key === "itself") return target;
          return Reflect.get(target, key) as unknown;
        },
      });
    const counting = new Proxy(env.DB, {
      get(target, key) {
        if (key === "prepare") return (query: string) => statement(target.prepare(query));
        if (key === "batch")
          return async (list: (D1PreparedStatement & { itself: D1PreparedStatement })[]) =>
            (await target.batch(list.map((p) => p.itself))).map(count);
        return Reflect.get(target, key) as unknown;
      },
    });
    const counted = drizzle(counting, { schema: s });
    const readBy = async (run: (ctx: WriteContext) => Promise<unknown>) => {
      rows.read = 0;
      await run({ ...plan.ctx(), db: counted });
      expect(rows.read).toBeGreaterThan(0);
      return rows.read;
    };
    return { ...plan, ids, readBy };
  }

  it("are few for a change that moves no money, however old the transaction", async () => {
    const { planId, chequing, groceries, ids, readBy } = await measured();
    const [line] = await db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, ids[0]!));
    expect(await readBy((ctx) => setCleared(ctx, ids[0]!, true))).toBeLessThan(100);
    const memo = {
      accountId: chequing,
      date: "2020-01-05",
      memo: "just a memo",
      lines: [{ id: line!.id, categoryId: groceries, amount: cents(-100) }],
    };
    expect(await readBy((ctx) => updateTransaction(ctx, ids[0]!, memo))).toBeLessThan(100);
    // Changing its amount does need its month and the ones after.
    expect(
      await readBy((ctx) =>
        updateTransaction(ctx, ids[0]!, { ...memo, lines: [{ ...memo.lines[0]!, amount: cents(-200) }] }),
      ),
    ).toBeGreaterThan(300);
    expect(await rebuildStatements(db, planId, DECEMBER)).toHaveLength(0);
  });

  it("are as few after money assigned a year ahead is taken back", async () => {
    const { ctx, groceries, readBy } = await measured();
    const edit = (amount: number) =>
      readBy((c) => assign(c, { month: DECEMBER, categoryId: groceries, amount: cents(amount) }));
    await edit(100);
    const before = await edit(200);
    const far = await assign(ctx(), { month: "2027-12", categoryId: groceries, amount: cents(100) });
    expect(await edit(300)).toBeGreaterThan(before);
    await undoActivity(ctx(), far.activityId);
    // The change after it, too: the undo itself removed the months.
    expect(await edit(400)).toBe(before);
  });

  it("are only the chosen transactions' in a bulk edit", async () => {
    const { ids, readBy } = await measured();
    expect(
      await readBy((ctx) =>
        bulkEdit(ctx, { transactionIds: ids.slice(0, 5), change: { kind: "cleared", cleared: true } }),
      ),
    ).toBeLessThan(150);
  });

  it("are only the months' in a report, and only what matches in a category filter", async () => {
    const { ctx, planId, chequing, groceries, readBy } = await measured();
    const dining = (
      await createCategory(ctx(), {
        groupId: (await db.query.categoryGroups.findFirst({ where: eq(s.categoryGroups.planId, planId) }))!.id,
        name: "Dining out",
      })
    ).value.id;
    await createTransaction(ctx(), {
      accountId: chequing,
      date: "2026-12-05",
      lines: [{ categoryId: groceries, amount: cents(-500) }],
    });
    await createTransaction(ctx(), {
      accountId: chequing,
      date: "2026-12-06",
      lines: [{ categoryId: dining, amount: cents(-700) }],
    });
    expect(
      await readBy(async (c) =>
        expect(await spendingRows(c.db, planId, { from: "2026-12-01", to: "2026-12-31" })).toHaveLength(2),
      ),
    ).toBeLessThan(100);
    expect(
      await readBy(async (c) =>
        expect((await register(c.db, planId, { categories: [dining], limit: 80 })).total).toBe(1),
      ),
    ).toBeLessThan(100);
    // One category's reads only its own lines, even in the months of 300 others.
    const wide = { from: "2020-01-01", to: "2024-12-31" };
    await createTransaction(ctx(), {
      accountId: chequing,
      date: "2020-01-06",
      lines: [{ categoryId: dining, amount: cents(-300) }],
    });
    expect(
      await readBy(async (c) =>
        expect(await spendingRows(c.db, planId, { ...wide, categoryId: dining })).toEqual([
          { month: "2020-01", categoryId: dining, amount: 300 },
        ]),
      ),
    ).toBeLessThan(20);
    // Ten years go past the filter by month, with the same answer.
    const all = await spendingRows(db, planId, { from: "2017-01-01", to: "2026-12-31" });
    expect(all.reduce((total, r) => total + r.amount, 0)).toBe(300 * 100 + 1_500);
  });

  it("are a quiet account's own in its register, and a payee's own for its last category", async () => {
    const { ctx, planId, card, groceries, readBy } = await measured();
    const { id } = (
      await createTransaction(ctx(), {
        accountId: card,
        date: "2019-12-05",
        payee: "Corner store",
        lines: [{ categoryId: groceries, amount: cents(-500) }],
      })
    ).value;
    const { payeeId } = (await db.query.transactions.findFirst({ where: eq(s.transactions.id, id) }))!;
    // Older than the other account's 300, which reading back by date would go through first.
    const listed = async (options: { accountId?: string; accounts?: string[] }) =>
      readBy(async (c) =>
        expect((await register(c.db, planId, { ...options, limit: 80 })).transactions.map((t) => t.id)).toContain(id),
      );
    expect(await listed({ accountId: card })).toBeLessThan(50);
    expect(await listed({ accounts: [card] })).toBeLessThan(50);
    expect(await readBy(async (c) => expect(await lastCategory(c.db, planId, payeeId!)).toBe(groceries))).toBeLessThan(
      50,
    );
  });

  it("are a payee's latest few for the category suggested while approving, which follows a new habit", async () => {
    const { ctx, planId, chequing, groceries, ids, readBy } = await measured();
    const groupId = (await db.query.categoryGroups.findFirst({ where: eq(s.categoryGroups.planId, planId) }))!.id;
    const dining = (await createCategory(ctx(), { groupId, name: "Dining out" })).value.id;
    const spend = async (date: string, categoryId: string | null) =>
      (
        await createTransaction(ctx(), {
          accountId: chequing,
          date,
          payee: "Shop",
          lines: [{ categoryId, amount: cents(-500) }],
        })
      ).value.id;
    const waiting = await spend("2026-12-10", null);
    const { payeeId } = (await db.query.transactions.findFirst({ where: eq(s.transactions.id, waiting) }))!;
    await db.update(s.transactions).set({ needsReview: true }).where(eq(s.transactions.id, waiting));
    // 300 in Groceries, one a day until October.
    const [first, ...others] = ids.map((id, i) =>
      db
        .update(s.transactions)
        .set({ payeeId, date: addDays("2026-10-31", -i) })
        .where(eq(s.transactions.id, id)),
    );
    await db.batch([first!, ...others]);
    const suggested = async () => {
      let categoryId: string | null = null;
      const read = await readBy(async (c) => {
        const view = await approvals(c.db, planId, { today: "2026-12-15" });
        categoryId = view.transactions.find((t) => t.id === waiting)!.suggestedCategoryId;
      });
      expect(read).toBeLessThan(250);
      return categoryId;
    };
    for (let day = 1; day <= 4; day++) await spend(`2026-12-0${day}`, dining);
    expect(await suggested()).toBe(groceries);
    for (let day = 5; day <= 6; day++) await spend(`2026-12-0${day}`, dining);
    expect(await suggested()).toBe(dining);
    // A hidden category's are passed over, for older ones in a category still in use.
    await db.update(s.categories).set({ hidden: true }).where(eq(s.categories.id, dining));
    expect(await suggested()).toBe(groceries);
  });

  it("leave out settled shared items in a month and on the Settle up screen", async () => {
    const { ctx, user, planId, ids, readBy } = await measured();
    const rileyId = ulid();
    await db.insert(s.plans).values({
      id: rileyId,
      householdId: user.householdId,
      name: "Riley's plan",
      personName: "Riley",
    });
    const pair = await createPair(db, user, { planAId: planId, planBId: rileyId }, ctx().now);
    const tab = (await db.query.tabs.findFirst({ where: eq(s.tabs.sharingPairId, pair.id) }))!;
    const settled = ulid();
    await db
      .insert(s.tabs)
      .values({ id: settled, sharingPairId: pair.id, name: "2020", status: "closed", closedAt: NOW });
    const lines = await db.select().from(s.transactionLines).where(eq(s.transactionLines.planId, planId));
    const old = lines.filter((l) => ids.includes(l.transactionId));
    // One to share, one on the open tab, and the rest settled.
    const items = old.map((l, i) => ({
      id: ulid(),
      sharingPairId: pair.id,
      lineId: l.id,
      payerPlanId: planId,
      date: "2020-01-05",
      description: "Shop",
      originalAmount: 100,
      sharedAmount: 100,
      payerShareBps: 5_000,
      tabId: i === 0 ? null : i === 1 ? tab.id : settled,
    }));
    for (let i = 0; i < items.length; i += 6) await db.insert(s.sharedItems).values(items.slice(i, i + 6));

    expect(
      await readBy(async (c) => {
        const view = await monthView(c.db, planId, DECEMBER, DECEMBER);
        // Half of each of the two that aren't settled.
        expect(view.groups.flatMap((g) => g.categories).reduce((total, x) => total + x.owed, 0)).toBe(100);
      }),
    ).toBeLessThan(200);
    expect(
      await readBy(async (c) => {
        const view = await settleView(c.db, pair);
        expect(view.toShare.map((i) => i.id)).toEqual([items[0]!.id]);
        expect(view.tabs.map((t) => t.items.map((i) => i.id))).toEqual([[items[1]!.id]]);
      }),
    ).toBeLessThan(100);
  });

  it("leave out other categories' lines when an old month changes", async () => {
    const { ctx, planId, readBy, chequing } = await measured();
    const groupId = (await db.query.categoryGroups.findFirst({ where: eq(s.categoryGroups.planId, planId) }))!.id;
    const dining = (await createCategory(ctx(), { groupId, name: "Dining out" })).value.id;
    // Groceries has 300 lines that month, each read with its transaction if they aren't left out.
    const read = await readBy((c) =>
      createTransaction(c, {
        accountId: chequing,
        date: "2020-01-06",
        lines: [{ categoryId: dining, amount: cents(-700) }],
      }),
    );
    expect(read).toBeLessThan(600);
    expect(await rebuildStatements(db, planId, DECEMBER)).toHaveLength(0);
  });

  /** A plan with ten more categories that have money every month since 2020, which every change could go through. */
  async function manyCategories() {
    const plan = await measured();
    const { ctx, planId, chequing, groceries } = plan;
    const groupId = (await db.query.categoryGroups.findFirst({ where: eq(s.categoryGroups.planId, planId) }))!.id;
    const others: string[] = [];
    for (let i = 0; i < 10; i++) {
      others.push((await createCategory(ctx(), { groupId, name: `Category ${i}` })).value.id);
      await assign(ctx(), { month: "2020-01", categoryId: others[i]!, amount: cents(1_000) });
    }
    const lines = [groceries, ...others].map((categoryId) => ({ categoryId, amount: cents(-100) }));
    const split = (await createTransaction(ctx(), { accountId: chequing, date: "2020-01-07", lines })).value.id;
    const right = async () => expect(await rebuildStatements(db, planId, DECEMBER)).toHaveLength(0);
    return { ...plan, others, split, right };
  }

  it("leave out other categories' months when an old one changes", async () => {
    const { others, readBy, right } = await manyCategories();
    // The 9 others have 84 months each.
    const read = await readBy((c) => assign(c, { month: "2020-01", categoryId: others[0]!, amount: cents(500) }));
    expect(read).toBeLessThan(1_200);
    await right();
  });

  it("leave out a split's other lines when one changes, but not when the split itself does", async () => {
    const { ctx, chequing, split, others, readBy, right } = await manyCategories();
    const stored = await db
      .select()
      .from(s.transactionLines)
      .where(eq(s.transactionLines.transactionId, split))
      .orderBy(s.transactionLines.id);
    const lines = stored.map((l) => ({ id: l.id, categoryId: l.categoryId, amount: cents(l.amount) }));
    const at = lines.findIndex((l) => l.categoryId === others[0]);
    const moved = lines.map((l, i) => (i === at ? { ...l, categoryId: others[1]! } : l));
    const edit = { accountId: chequing, date: "2020-01-07", lines: moved };
    const one = await readBy((c) => updateTransaction(c, split, edit));
    await right();
    const later = await readBy((c) => updateTransaction(c, split, { ...edit, date: "2020-02-07" }));
    await right();
    expect(one).toBeLessThan(later);
    const deleted = await deleteTransaction(ctx(), split);
    await right();
    await undoActivity(ctx(), deleted.activityId);
    await right();
  });

  it("equal a rebuild after any mix of changes to old months, splits and overspending included", async () => {
    const { ctx, chequing, card, groceries, others, right } = await manyCategories();
    // The same mix every time: a small generator with a fixed seed.
    let seed = 11;
    const pick = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const some = [groceries, ...others.slice(0, 4)];
    const months = ["2020-01", "2020-02", "2020-03", "2021-06", "2026-11", DECEMBER];
    const month = () => months[pick(months.length)]!;
    const line = () => ({
      categoryId: pick(5) ? some[pick(some.length)]! : null,
      amount: cents(pick(9_000) - 7_000),
    });
    const made: { id: string; accountId: string; date: string; lines: ReturnType<typeof line>[] }[] = [];
    for (let i = 0; i < 40; i++) {
      const what = pick(6);
      const old = made[pick(made.length || 1)];
      if (what === 0 || !old) {
        const added = { accountId: chequing, date: `${month()}-10`, lines: Array.from({ length: 1 + pick(4) }, line) };
        made.push({ ...added, id: (await createTransaction(ctx(), added)).value.id });
      } else if (what === 1) {
        // One line of it.
        const stored = await db
          .select()
          .from(s.transactionLines)
          .where(eq(s.transactionLines.transactionId, old.id))
          .orderBy(s.transactionLines.id);
        const lines = stored.map((l) => ({ id: l.id, categoryId: l.categoryId, amount: cents(l.amount) }));
        lines[pick(lines.length)]!.categoryId = some[pick(some.length)]!;
        await updateTransaction(ctx(), old.id, { accountId: old.accountId, date: old.date, lines });
      } else if (what === 2) {
        // The account or the month, which every line follows.
        if (pick(2)) old.accountId = old.accountId === card ? chequing : card;
        else old.date = `${month()}-10`;
        await updateTransaction(ctx(), old.id, { accountId: old.accountId, date: old.date, lines: old.lines });
      } else if (what === 3) {
        const { activityId } = await deleteTransaction(ctx(), old.id);
        await right();
        if (pick(2)) await undoActivity(ctx(), activityId);
        else made.splice(made.indexOf(old), 1);
      } else await assign(ctx(), { month: month(), categoryId: some[pick(some.length)]!, amount: cents(pick(9_000)) });
      await right();
    }
  });
});
