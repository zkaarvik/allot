import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { approvals } from "../queries/approvals";
import { register } from "../queries/lists";
import { approve, dismissChanged, dismissVanished, joinSame, pairAsTransfer } from "./approvals";
import { applyBankPage } from "./bankSync";
import { createTransaction, updateTransaction } from "./transactions";
import { undoActivity } from "./undo";
import { db, expectConsistent, NOW, setup, TODAY, txn } from "../test/bankPlan";

const linesOf = (transactionId: string) =>
  db.query.transactionLines.findMany({ where: eq(s.transactionLines.transactionId, transactionId) });
const row = (id: string) => db.query.transactions.findFirst({ where: eq(s.transactions.id, id) });

/** D1, noting the queries sent to it, in a batch or not, and the trips they took. */
function watched() {
  const queries: string[] = [];
  const trips = { count: 0 };
  const d1 = new Proxy(env.DB, {
    get(target, key) {
      if (key === "prepare")
        return (query: string) => {
          queries.push(query);
          return target.prepare(query);
        };
      if (key === "batch")
        return (list: D1PreparedStatement[]) => {
          trips.count++;
          return target.batch(list);
        };
      return Reflect.get(target, key) as unknown;
    },
  });
  return { logged: drizzle(d1, { schema: s }), queries, trips };
}

describe("approving", () => {
  it("writes the 1 of needs_review into its queries, which production D1 needs to use the index", async () => {
    const { planId, chequing } = await setup();
    const { logged, queries } = watched();
    await approvals(logged, planId, { today: TODAY });
    await approvals(logged, planId, { accountId: chequing, today: TODAY });
    // The count, the transactions and their lines.
    expect(queries.filter((q) => q.includes(`"needs_review" = 1`))).toHaveLength(6);
    expect(queries.filter((q) => q.includes(`"needs_review" = ?`))).toEqual([]);
  });

  it("lists what waits in two trips to the database, from indexes", async () => {
    const { ctx, planId, chequing, groceries, sync } = await setup();
    await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-12-10",
      payee: "Old name",
      lines: [{ categoryId: groceries, amount: cents(-1500) }],
    });
    await applyBankPage(sync, { added: [txn("a", { amount: -1500 })], nextCursor: "c1" });
    const { logged, queries, trips } = watched();
    expect((await approvals(logged, planId, { today: TODAY })).transactions).toHaveLength(1);
    expect(queries).toHaveLength(10);
    expect(trips.count).toBe(2);
    for (const query of queries) {
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${query}`)
        .bind(...Array.from({ length: query.split("?").length - 1 }, () => null))
        .all<{ detail: string }>();
      const steps = plan.results.map((r) => r.detail);
      // Neither every transaction or line, nor every one of the plan's.
      expect(steps.filter((d) => /SCAN (transactions|transaction_lines)|transactions_plan_date/.test(d))).toEqual([]);
    }
  });

  it("refuses another plan's category, and approves nothing", async () => {
    const { ctx, planId, chequing, groceries, sync } = await setup();
    const elsewhere = await setup();
    await applyBankPage(sync, { added: [txn("a"), txn("b", { amount: -1500 })], nextCursor: "c1" });
    const [one, two] = (await approvals(db, planId, { accountId: chequing, today: TODAY })).transactions;
    await expect(
      approve(ctx, [
        { transactionId: one!.id, categoryId: groceries },
        { transactionId: two!.id, categoryId: elsewhere.groceries },
      ]),
    ).rejects.toMatchObject({ status: 404, code: "category_not_found" });
    expect(await row(one!.id)).toMatchObject({ needsReview: true });
  });

  it("suggests the payee's usual category, approves with it, and keeps the totals right", async () => {
    const { ctx, planId, chequing, groceries, dining, sync } = await setup();
    // Save-On-Foods was Groceries twice and Dining out once; a split doesn't count.
    for (const [date, categoryId] of [
      ["2026-11-03", groceries],
      ["2026-11-10", groceries],
      ["2026-11-20", dining],
    ] as const) {
      await createTransaction(ctx, {
        accountId: chequing,
        date,
        payee: "Save-On-Foods",
        lines: [{ categoryId, amount: cents(-2000) }],
      });
    }
    await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-11-25",
      payee: "Save-On-Foods",
      lines: [
        { categoryId: dining, amount: cents(-1000) },
        { categoryId: dining, amount: cents(-1000) },
      ],
    });
    await applyBankPage(sync, {
      added: [txn("a"), txn("b", { amount: -1500, description: "NEW PLACE", merchantName: "New Place" })],
      nextCursor: "c1",
    });

    const waiting = await approvals(db, planId, { accountId: chequing, today: TODAY });
    expect(waiting.total).toBe(2);
    const saveOn = waiting.transactions.find((t) => t.payee === "Save-On-Foods")!;
    const newPlace = waiting.transactions.find((t) => t.payee === "New Place")!;
    expect(saveOn).toMatchObject({
      needsCategory: true,
      suggestedCategoryId: groceries,
      payeeRaw: "SAVE ON FOODS #912",
    });
    expect(newPlace).toMatchObject({ needsCategory: true, suggestedCategoryId: null });

    // The register lists approved transactions only: the ones to approve are pinned above it.
    const listed = await register(db, planId, { accountId: chequing, limit: 90 });
    expect(listed.transactions.map((t) => t.id)).not.toContain(saveOn.id);

    await expect(approve(ctx, [{ transactionId: newPlace.id }])).rejects.toMatchObject({ code: "category_needed" });
    const result = await approve(ctx, [{ transactionId: saveOn.id, categoryId: groceries }]);
    expect(result.summary).toBe("Approved −$42.17 at Save-On-Foods in Scotiabank chequing");
    expect(await row(saveOn.id)).toMatchObject({ needsReview: false });
    expect((await linesOf(saveOn.id))[0]).toMatchObject({ categoryId: groceries });
    await expectConsistent(planId);

    await expect(approve(ctx, [{ transactionId: saveOn.id }])).rejects.toMatchObject({ code: "already_approved" });

    // Undo puts it back to approve, with no category.
    await undoActivity({ db, user: ctx.user, now: NOW }, result.activityId);
    expect(await row(saveOn.id)).toMatchObject({ needsReview: true });
    expect((await linesOf(saveOn.id))[0]).toMatchObject({ categoryId: null });
    await expectConsistent(planId);
  });

  it("approves several at once, and tracking accounts need no category", async () => {
    const { ctx, planId, chequing, rrsp, groceries, sync } = await setup();
    await applyBankPage(sync, {
      added: [
        txn("a"),
        txn("b", { amount: -900 }),
        txn("r", { providerAccountId: "td-rrsp", amount: 12_000, description: "GROWTH" }),
      ],
      nextCursor: "c1",
    });
    const all = await approvals(db, planId, { today: TODAY });
    expect(all.total).toBe(3);
    const tracked = all.transactions.find((t) => t.accountId === rrsp)!;
    expect(tracked.needsCategory).toBe(false);
    const inChequing = all.transactions.filter((t) => t.accountId === chequing);

    const result = await approve(ctx, [
      ...inChequing.map((t) => ({ transactionId: t.id, categoryId: groceries })),
      { transactionId: tracked.id },
    ]);
    expect(result.summary).toBe("Approved 3 transactions in 2 accounts");
    expect((await approvals(db, planId, { today: TODAY })).total).toBe(0);
    await expectConsistent(planId);
  });

  it("suggests the other side of a card payment and makes the two a transfer", async () => {
    const { ctx, planId, chequing, visa, sync } = await setup();
    await applyBankPage(sync, {
      added: [
        txn("pay-out", {
          amount: -50_000,
          date: "2026-12-10",
          description: "SCOTIABANK VISA PAYMENT",
          merchantName: undefined,
        }),
        txn("pay-in", {
          providerAccountId: "td-visa",
          amount: 50_000,
          date: "2026-12-11",
          description: "PAYMENT THANK YOU",
          merchantName: undefined,
        }),
        txn("coffee", { amount: -500, date: "2026-12-11" }),
      ],
      nextCursor: "c1",
    });
    const waiting = await approvals(db, planId, { today: TODAY });
    const out = waiting.transactions.find((t) => t.amount === -50_000)!;
    const into = waiting.transactions.find((t) => t.amount === 50_000)!;
    expect(out.suggestedTransfer).toMatchObject({ id: into.id, accountId: visa, date: "2026-12-11", waiting: true });
    expect(into.suggestedTransfer).toMatchObject({ id: out.id, accountId: chequing });
    expect(waiting.transactions.find((t) => t.amount === -500)!.suggestedTransfer).toBeNull();

    const result = await pairAsTransfer(ctx, { transactionId: into.id, otherTransactionId: out.id });
    expect(result.summary).toBe("Made a transfer of $500.00 from Scotiabank chequing to Scotiabank Visa");
    expect(await row(out.id)).toMatchObject({ transferTransactionId: into.id, needsReview: false, date: "2026-12-10" });
    // The transfer takes the date the money left; the bank's link stays.
    expect(await row(into.id)).toMatchObject({
      transferTransactionId: out.id,
      needsReview: false,
      date: "2026-12-10",
      externalId: "pay-in",
    });
    expect((await linesOf(into.id)).map((l) => l.categoryId)).toEqual([null]);
    await expectConsistent(planId);

    await expect(pairAsTransfer(ctx, { transactionId: into.id, otherTransactionId: out.id })).rejects.toMatchObject({
      code: "is_transfer",
    });
    await undoActivity({ db, user: ctx.user, now: NOW }, result.activityId);
    expect(await row(into.id)).toMatchObject({ transferTransactionId: null, needsReview: true, date: "2026-12-11" });
    await expectConsistent(planId);
  });

  it("asks for a category when a transfer goes to a tracking account", async () => {
    const { ctx, planId, rrsp, groceries, sync } = await setup();
    await applyBankPage(sync, {
      added: [
        txn("out", { amount: -20_000, description: "RRSP CONTRIBUTION", merchantName: undefined }),
        txn("in", {
          providerAccountId: "td-rrsp",
          amount: 20_000,
          description: "CONTRIBUTION",
          merchantName: undefined,
        }),
      ],
      nextCursor: "c1",
    });
    const waiting = await approvals(db, planId, { today: TODAY });
    const out = waiting.transactions.find((t) => t.amount < 0)!;
    const into = waiting.transactions.find((t) => t.accountId === rrsp)!;
    await expect(pairAsTransfer(ctx, { transactionId: out.id, otherTransactionId: into.id })).rejects.toMatchObject({
      code: "category_required",
    });
    await pairAsTransfer(ctx, { transactionId: out.id, otherTransactionId: into.id, categoryId: groceries });
    expect((await linesOf(out.id)).map((l) => l.categoryId)).toEqual([groceries]);
    expect((await linesOf(into.id)).map((l) => l.categoryId)).toEqual([null]);
    await expectConsistent(planId);
  });

  it("offers the one from YNAB a bank transaction may be, and joins them, with Undo", async () => {
    const { ctx, planId, chequing, groceries, sync } = await setup();
    const rent = (
      await createTransaction(ctx, {
        accountId: chequing,
        date: "2026-11-30",
        payee: "Landlord",
        lines: [{ categoryId: groceries, amount: cents(-150_000) }],
      })
    ).value.id;
    await db.update(s.transactions).set({ source: "ynab", externalId: "ynab-1" }).where(eq(s.transactions.id, rent));
    await applyBankPage(sync, {
      added: [
        txn("rent", { date: "2026-12-01", amount: -150_000, description: "E-TRANSFER 0042", merchantName: undefined }),
        txn("other", { amount: -999 }),
      ],
      nextCursor: "c1",
    });

    const waiting = await approvals(db, planId, { today: TODAY, accountId: chequing });
    expect(waiting.total).toBe(2);
    const bank = waiting.transactions.find((t) => t.amount === -150_000)!;
    expect(bank).toMatchObject({
      suggestedSame: { id: rent, date: "2026-11-30", payee: "Landlord" },
      suggestedTransfer: null,
    });
    const other = waiting.transactions.find((t) => t.amount === -999)!;
    expect(other.suggestedSame).toBeNull();
    await expect(joinSame(ctx, { transactionId: other.id, sameAsId: rent })).rejects.toMatchObject({
      code: "amounts_differ",
    });
    await expect(joinSame(ctx, { transactionId: rent, sameAsId: bank.id })).rejects.toMatchObject({
      code: "not_from_bank",
    });

    const row = (id: string) => db.query.transactions.findFirst({ where: eq(s.transactions.id, id) });
    const before = await row(rent);
    const joined = await joinSame(ctx, { transactionId: bank.id, sameAsId: rent });
    // YNAB's keeps its payee, category and approval; the line moves to the bank's month.
    expect(await row(rent)).toMatchObject({
      externalId: "rent",
      date: "2026-12-01",
      payeeRaw: "E-TRANSFER 0042",
      needsReview: false,
      payeeId: before!.payeeId,
      deletedAt: null,
    });
    expect(
      await db.query.transactionLines.findFirst({ where: eq(s.transactionLines.transactionId, rent) }),
    ).toMatchObject({ month: "2026-12", categoryId: groceries });
    expect((await row(bank.id))!.deletedAt).not.toBeNull();
    await expectConsistent(planId);

    // What the bank says next reaches the one that stayed, and sending it again adds nothing.
    expect(
      await applyBankPage(sync, { added: [txn("rent", { date: "2026-12-01", amount: -150_000 })], nextCursor: "c2" }),
    ).toMatchObject({ inserted: 0, duplicates: 1 });
    await undoActivity({ db, user: ctx.user, now: NOW }, joined.activityId);
    expect(await row(rent)).toMatchObject({ externalId: "ynab-1", date: "2026-11-30", connectionAccountId: null });
    expect(await row(bank.id)).toMatchObject({ externalId: "rent", deletedAt: null });
    await expectConsistent(planId);
  });

  it("offers an entry named something else, which stays for its own transaction when it isn't the same", async () => {
    const { ctx, planId, chequing, dining, sync } = await setup();
    const nandos = (
      await createTransaction(ctx, {
        accountId: chequing,
        date: "2026-12-12",
        payee: "Nando's",
        lines: [{ categoryId: dining, amount: cents(-2000) }],
      })
    ).value.id;
    await applyBankPage(sync, {
      added: [txn("gas", { date: "2026-12-10", amount: -2000, description: "SHELL C01234", merchantName: "Shell" })],
      nextCursor: "c1",
    });
    const waiting = await approvals(db, planId, { today: TODAY, accountId: chequing });
    expect(waiting.transactions).toMatchObject([{ payee: "Shell", suggestedSame: { id: nandos, payee: "Nando's" } }]);

    expect(
      await applyBankPage(sync, {
        added: [
          txn("lunch", {
            date: "2026-12-13",
            amount: -2000,
            description: "NANDO'S VANCOUVER",
            merchantName: "Nando's",
          }),
        ],
        nextCursor: "c2",
      }),
    ).toMatchObject({ matched: 1, inserted: 0 });
    expect(await db.query.transactions.findFirst({ where: eq(s.transactions.id, nandos) })).toMatchObject({
      externalId: "lunch",
    });
    expect((await approvals(db, planId, { today: TODAY, accountId: chequing })).transactions).toMatchObject([
      { payee: "Shell", suggestedSame: null },
    ]);
    await expectConsistent(planId);
  });

  it("notes a pending transaction the bank removed until it's dismissed", async () => {
    const { ctx, planId, chequing, sync } = await setup();
    await applyBankPage(sync, {
      added: [
        txn("hold", { pending: true, amount: -20_000, description: "HOTEL HOLD", merchantName: "Harbour Hotel" }),
      ],
      nextCursor: "c1",
    });
    await applyBankPage(sync, { added: [], removed: [{ providerTxnId: "hold" }], nextCursor: "c2" });

    const waiting = await approvals(db, planId, { accountId: chequing, today: TODAY });
    expect(waiting.total).toBe(0);
    expect(waiting.vanished).toEqual([
      expect.objectContaining({ amount: -20_000, payee: "Harbour Hotel", date: "2026-12-10" }),
    ]);

    const result = await dismissVanished(
      ctx,
      waiting.vanished.map((v) => v.id),
    );
    expect(result.summary).toBe("Dismissed the note about a removed pending transaction of −$200.00");
    expect((await approvals(db, planId, { accountId: chequing, today: TODAY })).vanished).toEqual([]);
    await expectConsistent(planId);
  });

  it("notes an approved pending transaction whose amount the bank changed, until it's dismissed", async () => {
    const { ctx, planId, chequing, groceries, sync } = await setup();
    const gas = { pending: true, description: "SHELL C01234", merchantName: "Shell" };
    const read = () => approvals(db, planId, { accountId: chequing, today: TODAY });
    await applyBankPage(sync, { added: [txn("gas", { ...gas, amount: -100 })], nextCursor: "c1" });
    const [waiting] = (await read()).transactions;
    await approve(ctx, [{ transactionId: waiting!.id, categoryId: groceries }]);
    expect((await read()).changed).toEqual([]);

    await applyBankPage(sync, { added: [], modified: [txn("gas", { ...gas, amount: -5275 })], nextCursor: "c2" });
    // Posting it with the new amount keeps the note.
    await applyBankPage(sync, {
      added: [txn("gas-posted", { ...gas, pending: false, pendingProviderTxnId: "gas", amount: -5275 })],
      nextCursor: "c3",
    });
    expect((await read()).changed).toEqual([
      {
        id: waiting!.id,
        accountId: chequing,
        date: "2026-12-10",
        amount: -5275,
        approvedAmount: -100,
        payee: "Shell",
      },
    ]);

    const result = await dismissChanged(ctx, [waiting!.id]);
    expect(result.summary).toBe("Dismissed the note about an amount the bank changed from −$1.00 to −$52.75");
    expect((await read()).changed).toEqual([]);
    await expect(dismissChanged(ctx, [waiting!.id])).rejects.toMatchObject({ code: "already_dismissed" });
    await expectConsistent(planId);
  });

  it("drops the note about a changed amount once a person changes the amount", async () => {
    const { ctx, planId, chequing, groceries, sync } = await setup();
    await applyBankPage(sync, { added: [txn("gas", { pending: true, amount: -100 })], nextCursor: "c1" });
    const read = () => approvals(db, planId, { accountId: chequing, today: TODAY });
    const { id } = (await read()).transactions[0]!;
    await approve(ctx, [{ transactionId: id, categoryId: groceries }]);
    await applyBankPage(sync, {
      added: [],
      modified: [txn("gas", { pending: true, amount: -5275 })],
      nextCursor: "c2",
    });
    const save = (memo: string, amount: number) =>
      updateTransaction(ctx, id, {
        accountId: chequing,
        date: "2026-12-10",
        payee: "Save-On-Foods",
        memo,
        lines: [{ categoryId: groceries, amount: cents(amount) }],
      });
    await save("Fuel", -5275);
    expect((await read()).changed).toHaveLength(1);
    await save("Fuel", -6000);
    expect((await read()).changed).toEqual([]);
  });
});
