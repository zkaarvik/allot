/** A bank account that starts feeding another account: what was pending in the old one is still updated there. */
import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { developmentEnv } from "../test/api";
import { db, expectConsistent, NOW, setup, TODAY, txn } from "../test/bankPlan";
import { createAccount } from "./accounts";
import { applyBankPage, type BankPage } from "./bankSync";
import { linkAccount } from "./connections";
import { createTransaction, deleteTransaction } from "./transactions";

const pending = txn("p", { pending: true, amount: -3000, date: "2026-12-14" });
const posted = txn("a", { pendingProviderTxnId: "p", amount: -3450, date: "2026-12-16" });
const removed = [{ providerTxnId: "p" }];

/** The plan from `setup` with $30.00 pending in chequing, whose bank account then feeds a new account from today. */
async function changed() {
  const base = await setup();
  const { ctx, planId, chequing, sync } = base;
  await applyBankPage(sync, { added: [pending] });
  const joint = (await createAccount(ctx, { name: "Joint", kind: "chequing", startingBalance: cents(0) })).value.id;
  const plan = (await db.query.plans.findFirst({ where: eq(s.plans.id, planId) }))!;
  const bank = (await db.query.connectionAccounts.findFirst({
    where: and(
      eq(s.connectionAccounts.connectionId, sync.connectionId),
      eq(s.connectionAccounts.providerAccountId, "scotia-chq"),
    ),
  }))!;
  const link = { env: developmentEnv, db, plan, userId: ctx.user.id, now: NOW + 1000 };
  await linkAccount(link, bank.id, { accountId: joint, activeFrom: TODAY });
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
  return { ...base, joint, apply, old: () => rowsIn(chequing), new: () => rowsIn(joint) };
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
