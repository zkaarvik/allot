/**
 * A bank account that starts feeding another account: what was pending in the old one is still updated there,
 * and what had posted there isn't added to the new one.
 */
import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { developmentEnv } from "../test/api";
import { db, expectConsistent, NOW, setup, TODAY, txn } from "../test/bankPlan";
import { tripsCounted } from "../test/tripsCounted";
import { createAccount } from "./accounts";
import { applyBankPage, type BankPage } from "./bankSync";
import { linkAccount } from "./connections";
import { createTransaction, deleteTransaction } from "./transactions";

const pending = txn("p", { pending: true, amount: -3000, date: "2026-12-14" });
const posted = txn("a", { pendingProviderTxnId: "p", amount: -3450, date: "2026-12-16" });
const removed = [{ providerTxnId: "p" }];

/**
 * The plan from `setup` with $30.00 pending in chequing (or `first`, and `next`), whose bank account then feeds a new
 * account from today, or one from YNAB from two weeks before its data ends.
 */
async function changed({
  first = [pending],
  next,
  ynab = false,
}: { first?: BankPage["added"]; next?: BankPage; ynab?: boolean } = {}) {
  const base = await setup();
  const { ctx, planId, chequing, sync } = base;
  await applyBankPage(sync, { added: first });
  if (next) await applyBankPage(sync, next);
  const joint = (await createAccount(ctx, { name: "Joint", kind: "chequing", startingBalance: cents(0) })).value.id;
  if (ynab) {
    await db.update(s.accounts).set({ ynabId: "y-joint" }).where(eq(s.accounts.id, joint));
    await db.insert(s.ynabImports).values({
      planId,
      ynabPlanName: "Y",
      importedAt: NOW,
      importedBy: ctx.user.id,
      figures: "{}",
      acceptedAt: NOW,
      acceptedBy: ctx.user.id,
      cutOverDate: "2026-12-14",
    });
  }
  const plan = (await db.query.plans.findFirst({ where: eq(s.plans.id, planId) }))!;
  const banks = await db.query.connectionAccounts.findMany({
    where: eq(s.connectionAccounts.connectionId, sync.connectionId),
  });
  const bankId = (providerAccountId: string) => banks.find((b) => b.providerAccountId === providerAccountId)!.id;
  const link = { env: developmentEnv, db, plan, userId: ctx.user.id, now: NOW + 1000 };
  await linkAccount(link, bankId("scotia-chq"), { accountId: joint, activeFrom: TODAY });
  let now = NOW + 1000;
  const apply = (page: BankPage) => applyBankPage({ ...sync, now: (now += 1000) }, page);
  const rowsIn = (accountId: string) =>
    db.query.transactions.findMany({
      where: and(
        eq(s.transactions.accountId, accountId),
        eq(s.transactions.source, "bank"),
        isNull(s.transactions.deletedAt),
      ),
    });
  return {
    ...base,
    joint,
    link,
    visaBank: bankId("td-visa"),
    apply,
    old: () => rowsIn(chequing),
    new: () => rowsIn(joint),
  };
}

describe("a pending transaction whose bank account now feeds another account", () => {
  it("posts in the old account, on the day of the change or later, and isn't added when the page comes again", async () => {
    const t = await changed();
    const page = { added: [posted, txn("b", { date: "2026-12-16", amount: -500 })], removed };
    expect(await t.apply(page)).toMatchObject({ posted: 1, inserted: 1, removed: 0 });
    expect(await t.apply(page)).toMatchObject({ posted: 0, inserted: 0, duplicates: 2, activityId: null });
    expect(await t.old()).toMatchObject([{ externalId: "a", status: "posted", amount: -3450, date: "2026-12-16" }]);
    expect(await t.new()).toMatchObject([{ externalId: "b" }]);
    await expectConsistent(t.planId);
  });

  it("posts there with a date from before the change", async () => {
    const t = await changed();
    expect(await t.apply({ added: [{ ...posted, date: "2026-12-14" }], removed })).toMatchObject({ posted: 1 });
    expect(await t.old()).toMatchObject([{ externalId: "a", status: "posted", amount: -3450 }]);
    expect(await t.new()).toEqual([]);
    await expectConsistent(t.planId);
  });

  it("changes there while pending, and goes when the bank drops it, with a note", async () => {
    const t = await changed();
    expect(await t.apply({ added: [pending], modified: [{ ...pending, amount: -3100 }] })).toMatchObject({
      modified: 1,
      inserted: 0,
    });
    const [row] = await t.old();
    expect(row).toMatchObject({ status: "pending", amount: -3100 });
    expect((await t.apply({ added: [], removed })).vanishedPending).toEqual([row!.id]);
    expect(await t.old()).toEqual([]);
    await expectConsistent(t.planId);
  });

  it("waits to be approved again when it posts at the amount of one entered there", async () => {
    const t = await changed();
    await db.update(s.transactions).set({ needsReview: false }).where(eq(s.transactions.externalId, "p"));
    await createTransaction(t.ctx, {
      accountId: t.chequing,
      date: "2026-12-14",
      payee: "Lunch",
      lines: [{ categoryId: t.dining, amount: cents(-3450) }],
    });
    await t.apply({ added: [posted], removed });
    expect(await t.old()).toMatchObject([{ externalId: "a", needsReview: true }]);
  });

  it("stays away once it has posted and been deleted", async () => {
    const t = await changed();
    await t.apply({ added: [posted], removed });
    await deleteTransaction({ ...t.ctx, now: NOW + 9000 }, (await t.old())[0]!.id);
    expect(await t.apply({ added: [posted], removed })).toMatchObject({ inserted: 0, duplicates: 1 });
    expect(await t.new()).toEqual([]);
  });

  it("is left alone in an account that's closed", async () => {
    const t = await changed();
    await db.update(s.accounts).set({ closed: true }).where(eq(s.accounts.id, t.chequing));
    expect(await t.apply({ added: [posted], removed })).toMatchObject({ posted: 0, removed: 0, inserted: 1 });
    expect(await t.old()).toMatchObject([{ externalId: "p", status: "pending", amount: -3000 }]);
    await expectConsistent(t.planId);
  });
});

describe("a posted transaction whose bank account now feeds another account", () => {
  const before = txn("before", { date: TODAY, amount: -2000 });
  const page: BankPage = { added: [before, txn("after", { date: TODAY, amount: -700 })] };

  it("isn't added to the new account when the bank sends it again, and stays as it was", async () => {
    const t = await changed({ first: [before] });
    const [row] = await t.old();
    expect(await t.apply(page)).toMatchObject({ inserted: 1, duplicates: 1 });
    expect(await t.apply({ added: [], modified: [{ ...before, amount: -2100 }] })).toMatchObject({ modified: 0 });
    expect(await t.old()).toEqual([row]);
    expect(await t.new()).toMatchObject([{ externalId: "after" }]);
    await expectConsistent(t.planId);
  });

  it("isn't added either when the old account is closed, or when it was deleted there", async () => {
    const closed = await changed({ first: [before] });
    await db.update(s.accounts).set({ closed: true }).where(eq(s.accounts.id, closed.chequing));
    expect(await closed.apply(page)).toMatchObject({ inserted: 1, duplicates: 1 });

    const deleted = await changed({ first: [before] });
    const id = (await deleted.old())[0]!.id;
    await db.update(s.transactions).set({ deletedAt: NOW }).where(eq(s.transactions.id, id));
    expect(await deleted.apply(page)).toMatchObject({ inserted: 1, duplicates: 1 });
  });

  it("is added to an account from YNAB getting its first bank, which reads everything again", async () => {
    const t = await changed({ first: [before], ynab: true });
    expect(await t.apply(page)).toMatchObject({ inserted: 2, duplicates: 0 });
    expect(await t.old()).toHaveLength(1);
    await expectConsistent(t.planId);
  });

  describe("in an account from YNAB getting its first bank", () => {
    /** As a person changing it after the switch would. */
    const edit = (externalId: string) =>
      db
        .update(s.transactions)
        .set({ updatedAt: NOW + 1500 })
        .where(eq(s.transactions.externalId, externalId));

    it("is added when a person changed the old one since, once, and what the bank says next is about the new one", async () => {
      const t = await changed({ first: [before], ynab: true });
      await edit("before");
      const [row] = await t.old();
      expect(await t.apply(page)).toMatchObject({ inserted: 2, duplicates: 0 });
      expect(await t.apply(page)).toMatchObject({ inserted: 0, duplicates: 2 });
      expect(await t.apply({ added: [], modified: [{ ...before, amount: -2100 }] })).toMatchObject({ modified: 1 });
      expect(await t.old()).toEqual([row]);
      expect(await t.new()).toMatchObject([
        { externalId: "before", amount: -2100 },
        { externalId: "after", amount: -700 },
      ]);
      await expectConsistent(t.planId);
    });

    it("is added when another bank account of the link feeds the old account now, changed there or not", async () => {
      const other = txn("other", { date: TODAY, amount: -900 });
      const t = await changed({ first: [before, other], ynab: true });
      await linkAccount(t.link, t.visaBank, { accountId: t.chequing, activeFrom: TODAY });
      await edit("other");
      const rows = await t.old();
      expect(await t.apply({ added: [before, other] })).toMatchObject({ inserted: 2, duplicates: 0 });
      expect(await t.apply({ added: [before, other] })).toMatchObject({ inserted: 0, duplicates: 2 });
      expect(await t.apply({ added: [], removed: [{ providerTxnId: "before" }] })).toMatchObject({ removed: 1 });
      expect(await t.old()).toEqual(rows);
      expect(await t.new()).toMatchObject([{ externalId: "other" }]);
      await expectConsistent(t.planId);
    });

    it("isn't added when it was pending at the change and posted in the old account, even if that's changed or closed", async () => {
      const t = await changed({ ynab: true });
      expect(await t.apply({ added: [posted], removed })).toMatchObject({ posted: 1, inserted: 0 });
      expect(await t.apply({ added: [posted], removed })).toMatchObject({ inserted: 0, duplicates: 1 });
      await db
        .update(s.transactions)
        .set({ updatedAt: NOW + 9000 })
        .where(eq(s.transactions.externalId, "a"));
      expect(await t.apply({ added: [posted], removed })).toMatchObject({ inserted: 0, duplicates: 1 });
      await db.update(s.accounts).set({ closed: true }).where(eq(s.accounts.id, t.chequing));
      expect(await t.apply({ added: [posted], removed })).toMatchObject({ inserted: 0, duplicates: 1 });
      expect(await t.old()).toHaveLength(1);
      expect(await t.new()).toEqual([]);
    });

    it("isn't added either when another bank account of the link feeds the old account now", async () => {
      const t = await changed({ ynab: true });
      await linkAccount(t.link, t.visaBank, { accountId: t.chequing, activeFrom: TODAY });
      expect(await t.apply({ added: [posted], removed })).toMatchObject({ posted: 1, inserted: 0 });
      expect(await t.apply({ added: [posted], removed })).toMatchObject({ inserted: 0, duplicates: 1 });
      expect(await t.new()).toEqual([]);
    });

    it("is added when it was pending once but posted before the change", async () => {
      const t = await changed({ ynab: true, next: { added: [{ ...posted, date: TODAY }], removed } });
      await edit("a");
      expect(await t.apply({ added: [{ ...posted, date: TODAY }] })).toMatchObject({ inserted: 1, duplicates: 0 });
      expect(await t.new()).toMatchObject([{ externalId: "a" }]);
    });

    it("costs one more trip to the database only when the page has something changed in the old account", async () => {
      const t = await changed({ first: [before], ynab: true });
      const queries = async () => {
        const { counted, trips } = tripsCounted();
        await applyBankPage({ ...t.sync, db: counted, now: NOW + 2000 }, { added: [], modified: [before] });
        return trips.alone;
      };
      const unchanged = await queries();
      await edit("before");
      expect(await queries()).toBe(unchanged + 1);
    });
  });
});
