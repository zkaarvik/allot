/**
 * Undo and redo of changes to what's shared, settled or in a category deleted since (technical design §12). The cases
 * that were once let through come first, then random sequences of changes, undos and redos.
 */
import { env } from "cloudflare:workers";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { cents } from "../../domain/money";
import { createAccount } from "./accounts";
import { pairAsTransfer } from "./approvals";
import { bulkEdit } from "./bulk";
import { createCategory, createGroup, deleteCategory } from "./categories";
import { ServiceError } from "./errors";
import { createTab, moveItems } from "./settle";
import { settlementPreview, settleTab, undoSettlement } from "./settlements";
import { shareLines, unshareLines, updateSharedItem } from "./sharedItems";
import { createPair, createSharedCategories, setMappings } from "./sharing";
import { rebuildStatements } from "./totals";
import { createTransaction, deleteTransaction, updateTransaction } from "./transactions";
import { redoActivity, undoActivity } from "./undo";
import type { WriteContext, WriteResult } from "./write";

const db = drizzle(env.DB, { schema: s });

/** 1 p.m. on Dec 15, 2026 in Vancouver. */
const NOW = Date.UTC(2026, 11, 15, 21);

/** Two plans that share, with their categories matched and a settlement account each. Every change is a second later. */
async function household() {
  let now = NOW;
  const householdId = ulid();
  const user: s.User = {
    id: ulid(),
    householdId,
    email: `${ulid().toLowerCase()}@allot.test`,
    name: "Sam",
    defaultPlanId: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
  await db.batch([
    db.insert(s.households).values({ id: householdId, name: "Test household" }),
    db.insert(s.users).values(user),
  ]);

  async function person(name: string) {
    const planId = ulid();
    await db.insert(s.plans).values({ id: planId, householdId, name: `${name}'s plan`, personName: name });
    const ctx = (): WriteContext => ({ db, user, planId, now: (now += 1000) });
    const groupId = (await createGroup(ctx(), { name: "Everyday" })).value.id;
    const category = async (called: string) => (await createCategory(ctx(), { groupId, name: called })).value.id;
    const account = async (called: string, onBudget: boolean) =>
      (
        await createAccount(ctx(), {
          name: called,
          kind: onBudget ? "chequing" : "investment",
          onBudget,
          startingBalance: cents(0),
          date: "2026-11-01",
        })
      ).value.id;
    const chequing = await account("Chequing", true);
    const rrsp = await account("RRSP", false);
    const [groceries, dining] = [await category("Groceries"), await category("Dining out")];
    await db.update(s.plans).set({ settlementAccountId: chequing }).where(eq(s.plans.id, planId));
    const plan = (await db.query.plans.findFirst({ where: eq(s.plans.id, planId) }))!;
    return { plan, ctx, category, chequing, rrsp, groceries, dining };
  }

  const [sam, riley] = [await person("Sam"), await person("Riley")];
  await createPair(db, user, { planAId: sam.plan.id, planBId: riley.plan.id }, NOW);
  const made = await createSharedCategories(db, user, ["Groceries", "Dining out"], NOW);
  const sharedGroceries = made.find((c) => c.name === "Groceries")!.id;
  const sharedDining = made.find((c) => c.name === "Dining out")!.id;
  for (const { plan, groceries, dining } of [sam, riley]) {
    const matches = [
      { categoryId: groceries, sharedCategoryId: sharedGroceries },
      { categoryId: dining, sharedCategoryId: sharedDining },
    ];
    await setMappings(db, user, plan, { import: matches }, NOW);
  }

  type Person = typeof sam;
  interface Purchase {
    accountId: string;
    categoryId: string | null;
    amount: number;
    date: string;
    payee: string;
    memo: string | null;
  }
  const input = (p: Purchase) => ({
    accountId: p.accountId,
    date: p.date,
    payee: p.payee,
    memo: p.memo,
    lines: [{ categoryId: p.categoryId, amount: cents(-p.amount) }],
  });
  const lineOf = async (transactionId: string) =>
    (await db.query.transactionLines.findFirst({ where: eq(s.transactionLines.transactionId, transactionId) }))!;
  const itemOn = (lineId: string) => db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, lineId) });

  /** A $50.00 purchase at Costco in Groceries, and how to change it. */
  async function buy(who: Person, over: Partial<Purchase> = {}) {
    let purchase: Purchase = {
      accountId: who.chequing,
      categoryId: who.groceries,
      amount: 5000,
      date: "2026-12-10",
      payee: "Costco",
      memo: null,
      ...over,
    };
    const added = await createTransaction(who.ctx(), input(purchase));
    const { id } = added.value;
    const lineId = (await lineOf(id)).id;
    return {
      id,
      lineId,
      added,
      change: (to: Partial<Purchase>) => {
        purchase = { ...purchase, ...to };
        return updateTransaction(who.ctx(), id, input(purchase));
      },
      share: () => shareLines(who.ctx(), { lineIds: [lineId] }),
      unshare: () => unshareLines(who.ctx(), [lineId]),
      item: async () => (await itemOn(lineId))!,
      stored: async () => (await db.query.transactions.findFirst({ where: eq(s.transactions.id, id) }))!,
    };
  }
  let tabs = 0;
  const openTab = async (who: Person) => (await createTab(who.ctx(), `Tab ${++tabs}`)).value.id;
  const move = (who: Person, itemId: string, tabId: string | null) =>
    moveItems(who.ctx(), { itemIds: [itemId], tabId });
  const settle = async (who: Person, tabId: string) => {
    const { result } = await settlementPreview(db, who.plan, tabId);
    return settleTab(who.ctx(), tabId, { netA: result.netA });
  };
  const undo = (id: string) => undoActivity({ db, user, now: (now += 1000) }, id);
  const redo = (id: string) => redoActivity({ db, user, now: (now += 1000) }, id);
  return { sam, riley, sharedDining, buy, openTab, move, settle, undo, redo };
}

const settled = { code: "shared_settled" };
const undoConflict = { code: "undo_conflict" };
const redoConflict = { code: "redo_conflict" };

describe("undo and redo once it's settled", () => {
  it("don't take an item off the settled tab, so it can't be settled twice", async () => {
    const { sam, riley, buy, openTab, move, settle, undo } = await household();
    const t = await buy(sam);
    await t.share();
    const tabId = await openTab(sam);
    const item = await t.item();
    const adding = await move(sam, item.id, tabId);
    const done = await settle(riley, tabId);

    await expect(undo(adding.activityId)).rejects.toMatchObject({
      ...settled,
      message: "This transaction is shared and already settled. Undo the settlement first.",
    });
    expect((await t.item()).tabId).toBe(tabId);

    // With the settlement undone, the change before it can be undone as usual.
    await undoSettlement(riley.ctx(), done.value.settlementId);
    await undo(adding.activityId);
    expect((await t.item()).tabId).toBeNull();
  });

  it("don't put an item on the settled tab", async () => {
    const { sam, buy, openTab, move, settle, undo } = await household();
    const [t, other] = [await buy(sam), await buy(sam)];
    await t.share();
    await other.share();
    const tabId = await openTab(sam);
    await move(sam, (await t.item()).id, tabId);
    await move(sam, (await other.item()).id, tabId);
    const off = await move(sam, (await t.item()).id, null);
    await settle(sam, tabId);
    await expect(undo(off.activityId)).rejects.toMatchObject(settled);
    expect((await t.item()).tabId).toBeNull();
  });

  it("don't change a settled item's split, or its transaction's amount, or delete it", async () => {
    const { sam, buy, openTab, move, settle, undo, redo } = await household();
    const t = await buy(sam);
    const deleting = await deleteTransaction(sam.ctx(), t.id);
    await undo(deleting.activityId);
    const spent = await t.change({ amount: 2000 });
    await undo(spent.activityId);
    await redo(spent.activityId);
    await t.share();
    const { id } = await t.item();
    const tabId = await openTab(sam);
    await move(sam, id, tabId);
    const split = await updateSharedItem(sam.ctx(), id, { payerShareBps: 2500 });
    await settle(sam, tabId);

    await expect(undo(split.activityId)).rejects.toMatchObject(settled);
    await expect(undo(spent.activityId)).rejects.toMatchObject(settled);
    expect(await t.item()).toMatchObject({ payerShareBps: 2500, originalAmount: 2000 });
    expect(await t.stored()).toMatchObject({ amount: -2000 });
  });

  it("don't redo deleting it", async () => {
    const { sam, buy, openTab, move, settle, undo, redo } = await household();
    const t = await buy(sam);
    const deleting = await deleteTransaction(sam.ctx(), t.id);
    await undo(deleting.activityId);
    await t.share();
    const tabId = await openTab(sam);
    await move(sam, (await t.item()).id, tabId);
    await settle(sam, tabId);
    await expect(redo(deleting.activityId)).rejects.toMatchObject(settled);
    expect((await t.stored()).deletedAt).toBeNull();
  });

  it("still change what a settled item doesn't depend on, even if a bank has changed its amount", async () => {
    const { sam, buy, openTab, move, settle, undo, redo } = await household();
    const t = await buy(sam);
    await t.share();
    const tabId = await openTab(sam);
    await move(sam, (await t.item()).id, tabId);
    await settle(sam, tabId);
    const item = await t.item();
    // As a sync leaves it: the transaction has the bank's amount, and the item the one that was settled.
    await db.update(s.transactionLines).set({ amount: -5500 }).where(eq(s.transactionLines.id, t.lineId));
    await db.update(s.transactions).set({ amount: -5500 }).where(eq(s.transactions.id, t.id));
    const moved = await bulkEdit(sam.ctx(), {
      transactionIds: [t.id],
      change: { kind: "categorise", categoryId: sam.dining },
    });
    await undo(moved.activityId);
    await redo(moved.activityId);
    expect(await t.item()).toEqual(item);
  });
});

describe("undo and redo of a change made before it was shared", () => {
  it.each(["amount", "date", "payee", "memo", "category"] as const)(
    "don't leave the shared item with another %s",
    async (what) => {
      const { sam, buy, undo, redo } = await household();
      const t = await buy(sam, what === "memo" ? { payee: "" } : {});
      const to = {
        amount: { amount: 2000 },
        date: { date: "2026-12-05" },
        payee: { payee: "Safeway" },
        memo: { memo: "Cake" },
        category: { categoryId: sam.dining },
      }[what];
      const changed = await t.change(to);
      await t.share();
      const item = await t.item();
      await expect(undo(changed.activityId)).rejects.toMatchObject(undoConflict);
      expect(await t.item()).toEqual(item);

      // Unticked, it can be undone. Shared again as it was before, redoing is refused for the same reason.
      await t.unshare();
      await undo(changed.activityId);
      await t.share();
      await expect(redo(changed.activityId)).rejects.toMatchObject(redoConflict);
    },
  );

  it("don't redo deleting it or making it a transfer", async () => {
    const { sam, buy, undo, redo } = await household();
    const t = await buy(sam);
    const deleting = await deleteTransaction(sam.ctx(), t.id);
    await undo(deleting.activityId);
    const into = await buy(sam, { accountId: sam.rrsp, categoryId: null, amount: -5000, payee: "" });
    const pairing = await pairAsTransfer(sam.ctx(), { transactionId: t.id, otherTransactionId: into.id });
    await undo(pairing.activityId);
    await t.share();
    await expect(redo(deleting.activityId)).rejects.toMatchObject(redoConflict);
    await expect(redo(pairing.activityId)).rejects.toMatchObject(redoConflict);
    expect(await t.stored()).toMatchObject({ deletedAt: null, transferTransactionId: null });
  });

  it("still change what isn't shared, such as the memo beside a payee", async () => {
    const { sam, buy, undo, redo } = await household();
    const t = await buy(sam);
    const changed = await t.change({ memo: "For the party" });
    await t.share();
    await undo(changed.activityId);
    await redo(changed.activityId);
    expect(await t.stored()).toMatchObject({ memo: "For the party" });
  });

  it("still change the category beside a shared one chosen by hand, and undo merging categories", async () => {
    const { sam, sharedDining, buy, undo, redo } = await household();
    const t = await buy(sam);
    await t.share();
    await updateSharedItem(sam.ctx(), (await t.item()).id, { sharedCategoryId: sharedDining });
    const moved = await t.change({ categoryId: sam.dining });
    await undo(moved.activityId);
    await redo(moved.activityId);
    expect(await t.item()).toMatchObject({ sharedCategoryId: sharedDining });

    // Snacks has no match, so it takes on Dining out's, and the item keeps its shared category.
    const snacks = await sam.category("Snacks");
    const merged = await deleteCategory(sam.ctx(), sam.dining, { moveTo: snacks, merge: true });
    await undo(merged.activityId);
    await redo(merged.activityId);
    await undo(merged.activityId);
    expect(await t.item()).toMatchObject({ sharedCategoryId: sharedDining });
  });
});

it("undo doesn't put a transaction back in a category deleted since", async () => {
  const { sam, buy, undo } = await household();
  const snacks = await sam.category("Snacks");
  const t = await buy(sam, { categoryId: snacks });
  const moved = await t.change({ categoryId: sam.groceries });
  const deleting = await deleteCategory(sam.ctx(), snacks, {});
  await expect(undo(moved.activityId)).rejects.toMatchObject(undoConflict);
  await undo(deleting.activityId);
  await undo(moved.activityId);
  const line = await db.query.transactionLines.findFirst({ where: eq(s.transactionLines.id, t.lineId) });
  expect(line!.categoryId).toBe(snacks);
});

/** The same numbers from 0 up to 1 each time for a seed (mulberry32), so a sequence that fails can be run again. */
function randomFrom(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Two people change, share, settle, undo and redo things at random. Whatever they do, what's shared has to match its
 * transaction and what's settled has to stay as it was, and the latest change can always be undone and redone. A
 * change may be refused, but never fail in another way.
 */
it.each([1, 2, 3, 4, 5, 6])(
  "random changes, undos and redos keep what's shared and settled right (%i)",
  async (seed) => {
    const { sam, riley, sharedDining, buy, openTab, move, settle, undo, redo } = await household();
    const random = randomFrom(seed);
    const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)]!;
    const people = [sam, riley];
    const planIds = people.map((p) => p.plan.id);
    const bought = new Map(
      await Promise.all(people.map(async (p) => [p, [] as Awaited<ReturnType<typeof buy>>[]] as const)),
    );
    for (const p of people) bought.get(p)!.push(await buy(p), await buy(p, { categoryId: p.dining }));
    const categories = new Map(people.map((p) => [p, [p.groceries, p.dining]]));
    const made: string[] = [];
    const said: string[] = [];
    /** The items on each settled tab, as they were when it was settled. */
    const whenSettled = new Map<string, s.SharedItem[]>();
    const itemsOnTab = (tabId: string) =>
      db.query.sharedItems.findMany({ where: eq(s.sharedItems.tabId, tabId), orderBy: s.sharedItems.id });

    const openTabs = () =>
      db
        .select({ id: s.tabs.id })
        .from(s.tabs)
        .innerJoin(s.sharingPairs, eq(s.sharingPairs.id, s.tabs.sharingPairId))
        .where(and(eq(s.sharingPairs.planAId, sam.plan.id), eq(s.tabs.status, "open")));
    const items = async () =>
      (await db.query.sharedItems.findMany({ orderBy: s.sharedItems.id })).filter((i) =>
        planIds.includes(i.payerPlanId),
      );

    const steps: Record<string, () => Promise<WriteResult<unknown> | undefined>> = {
      buy: async () => {
        const who = pick(people);
        const t = await buy(who, { categoryId: pick(categories.get(who)!) });
        bought.get(who)!.push(t);
        return t.added;
      },
      change: () => {
        const who = pick(people);
        return pick(bought.get(who)!).change(
          pick([
            { amount: pick([1000, 2000, 5000]) },
            { date: pick(["2026-12-05", "2026-12-10"]) },
            { payee: pick(["Costco", "Safeway", ""]) },
            { memo: pick([null, "Cake"]) },
            { categoryId: pick(categories.get(who)!) },
            { accountId: who.rrsp, categoryId: null },
            { accountId: who.chequing, categoryId: who.groceries },
          ]),
        );
      },
      recategorise: () => {
        const who = pick(people);
        const transactionIds = bought.get(who)!.map((t) => t.id);
        return bulkEdit(who.ctx(), { transactionIds, change: { kind: "categorise", categoryId: who.dining } });
      },
      remove: () => {
        const who = pick(people);
        return deleteTransaction(who.ctx(), pick(bought.get(who)!).id);
      },
      share: () => pick(bought.get(pick(people))!).share(),
      unshare: () => pick(bought.get(pick(people))!).unshare(),
      open: async () => {
        await openTab(pick(people));
        return undefined;
      },
      putOn: async () => {
        const [all, tabs] = [await items(), await openTabs()];
        return all.length > 0 && tabs.length > 0 ? move(pick(people), pick(all).id, pick(tabs).id) : undefined;
      },
      takeOff: async () => {
        const on = (await items()).filter((i) => i.tabId !== null);
        return on.length > 0 ? move(pick(people), pick(on).id, null) : undefined;
      },
      split: async () => {
        const all = await items();
        const to = pick([{ payerShareBps: 2500 }, { sharedAmount: 1000 }, { sharedCategoryId: sharedDining }]);
        return all.length > 0 ? updateSharedItem(pick(people).ctx(), pick(all).id, to) : undefined;
      },
      settle: async () => {
        const tabs = await openTabs();
        if (tabs.length === 0) return undefined;
        const { id } = pick(tabs);
        const done = await settle(pick(people), id);
        whenSettled.set(id, await itemsOnTab(id));
        return done;
      },
      category: async () => {
        const who = pick(people);
        categories.get(who)!.push(await who.category(`Category ${ulid()}`));
        return undefined;
      },
      removeCategory: () => {
        const who = pick(people);
        const added = categories.get(who)!.slice(2);
        return added.length > 0
          ? deleteCategory(who.ctx(), pick(added), { moveTo: pick([who.groceries, who.dining]) })
          : Promise.resolve(undefined);
      },
      undoAny: () => (made.length > 0 ? undo(pick(made)) : Promise.resolve(undefined)),
      redoAny: () => (made.length > 0 ? redo(pick(made)) : Promise.resolve(undefined)),
    };
    // Sharing and undoing come up more often, as that's what goes wrong together.
    const names = [...Object.keys(steps), "share", "putOn", "putOn", "settle", "undoAny", "undoAny", "redoAny"];

    async function check() {
      const why = said.join("\n");
      const rows = await db
        .select({
          item: s.sharedItems,
          tab: s.tabs.status,
          amount: s.transactionLines.amount,
          transaction: s.transactions,
          payee: s.payees.name,
          onBudget: s.accounts.onBudget,
        })
        .from(s.sharedItems)
        .innerJoin(s.transactionLines, eq(s.transactionLines.id, s.sharedItems.lineId))
        .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
        .innerJoin(s.accounts, eq(s.accounts.id, s.transactions.accountId))
        .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
        .leftJoin(s.tabs, eq(s.tabs.id, s.sharedItems.tabId));
      for (const { item, tab, amount, transaction, payee, onBudget } of rows) {
        if (!planIds.includes(item.payerPlanId)) continue;
        expect({ cost: -amount, deletedAt: transaction.deletedAt, onBudget }, why).toEqual({
          cost: item.originalAmount,
          deletedAt: null,
          onBudget: true,
        });
        if (tab === "closed") continue;
        expect({ date: item.date, description: item.description }, why).toEqual({
          date: transaction.date,
          description: payee ?? transaction.memo ?? "",
        });
      }
      for (const [tabId, before] of whenSettled) {
        const tab = await db.query.tabs.findFirst({ where: eq(s.tabs.id, tabId) });
        if (tab?.status === "closed") expect(await itemsOnTab(tabId), why).toEqual(before);
        else whenSettled.delete(tabId);
      }
      for (const planId of planIds) {
        const inDeleted = await db
          .select({ id: s.transactionLines.id })
          .from(s.transactionLines)
          .innerJoin(s.categories, eq(s.categories.id, s.transactionLines.categoryId))
          .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
          .where(
            and(
              eq(s.transactionLines.planId, planId),
              isNotNull(s.categories.deletedAt),
              isNull(s.transactions.deletedAt),
            ),
          );
        expect(inDeleted, why).toEqual([]);
      }
    }

    for (let i = 0; i < 60; i++) {
      const name = pick(names);
      let done: WriteResult<unknown> | undefined;
      try {
        done = await steps[name]!();
        said.push(`${name}: ${done?.summary ?? "nothing"}`);
      } catch (err) {
        if (!(err instanceof ServiceError)) throw err;
        said.push(`${name}: refused, ${err.message}`);
      }
      await check();
      if (!done?.undoable) continue;
      made.push(done.activityId);
      // Straight after a change, nothing has happened since that could stop it being undone, and then redone.
      if (random() < 0.5) {
        said.push(`undo and redo ${done.summary}`);
        await expect(undo(done.activityId), said.join("\n")).resolves.toBeDefined();
        await check();
        if (done.action === "settlement.settle") continue;
        await expect(redo(done.activityId), said.join("\n")).resolves.toBeDefined();
        await check();
      }
    }
    for (const planId of planIds) expect(await rebuildStatements(db, planId, "2026-12")).toHaveLength(0);
  },
);
