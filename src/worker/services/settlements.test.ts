import { env } from "cloudflare:workers";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { ulid } from "ulid";
import { beforeAll, describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { SETTLEMENTS_PER_PAGE, settlementsOf, settlementsPage, settleView } from "../queries/settle";
import { readsNoted } from "../test/rowsRead";
import { createAccount } from "./accounts";
import { applyBankPage } from "./bankSync";
import { pairAsTransfer } from "./approvals";
import { bulkEdit } from "./bulk";
import { createCategory, createGroup } from "./categories";
import { addAllToDefault, createTab, moveItems, updateTab } from "./settle";
import { settlementDetails, settlementPreview, settleTab, undoSettlement } from "./settlements";
import { refuseSettlementChange, shareLines } from "./sharedItems";
import { createPair, createSharedCategories, setMappings, setSettlementAccount } from "./sharing";
import { createTransaction, deleteTransaction, updateTransaction } from "./transactions";
import { accountTotalsStatement, rebuildStatements } from "./totals";
import { redoActivity, undoActivity } from "./undo";
import type { WriteContext } from "./write";

const db = drizzle(env.DB, { schema: s });

/** 1 p.m. on Dec 15, 2026 in Vancouver. */
const NOW = Date.UTC(2026, 11, 15, 21);

interface Side {
  ctx: WriteContext;
  plan: s.Plan;
  chequing: string;
  groceries: string;
  dining: string;
}

let sam: Side;
let riley: Side;
let pair: s.SharingPair;
let sharedGroceries: string;
let sharedDining: string;
let connectionAccountId: string;

async function makePlan(householdId: string, user: s.User, name: string, person: string): Promise<Side> {
  const planId = ulid();
  await db.insert(s.plans).values({ id: planId, householdId, name, personName: person });
  const ctx: WriteContext = { db, user, planId, now: NOW };
  const group = (await createGroup(ctx, { name: "Everyday" })).value;
  const groceries = (await createCategory(ctx, { groupId: group.id, name: "Groceries" })).value.id;
  const dining = (await createCategory(ctx, { groupId: group.id, name: "Dining out" })).value.id;
  const chequing = (
    await createAccount(ctx, {
      name: "Chequing",
      kind: "chequing",
      startingBalance: cents(100_000),
      date: "2026-11-01",
    })
  ).value.id;
  const plan = (await db.query.plans.findFirst({ where: eq(s.plans.id, planId) }))!;
  return { ctx, plan, chequing, groceries, dining };
}

/** Spending in one plan, ticked as shared at 50/50; returns the item's id. */
async function spend(side: Side, categoryId: string, amount: number, date = "2026-12-10") {
  const t = (
    await createTransaction(side.ctx, {
      accountId: side.chequing,
      date,
      payee: "Shop",
      lines: [{ categoryId, amount: cents(-amount) }],
    })
  ).value;
  const line = (await db.query.transactionLines.findFirst({ where: eq(s.transactionLines.transactionId, t.id) }))!;
  await shareLines(side.ctx, { lineIds: [line.id] });
  return (await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, line.id) }))!.id;
}

const defaultTab = async () =>
  (await db.query.tabs.findFirst({
    where: and(eq(s.tabs.sharingPairId, pair.id), eq(s.tabs.isDefault, true), eq(s.tabs.status, "open")),
  }))!;
const settlementRows = (planId: string) =>
  db.query.transactions.findMany({
    where: and(eq(s.transactions.planId, planId), eq(s.transactions.source, "settlement")),
  });

async function expectConsistent() {
  for (const side of [sam, riley]) expect(await rebuildStatements(db, side.plan.id, "2026-12")).toHaveLength(0);
}

beforeAll(async () => {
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
  sam = await makePlan(householdId, user, "Sam's plan", "Sam");
  riley = await makePlan(householdId, user, "Riley's plan", "Riley");
  pair = await createPair(db, user, { planAId: sam.plan.id, planBId: riley.plan.id }, NOW);
  const made = await createSharedCategories(db, user, ["Groceries", "Dining out"], NOW);
  sharedGroceries = made.find((c) => c.name === "Groceries")!.id;
  sharedDining = made.find((c) => c.name === "Dining out")!.id;
  await setMappings(
    db,
    user,
    sam.plan,
    {
      import: [
        { categoryId: sam.groceries, sharedCategoryId: sharedGroceries },
        { categoryId: sam.dining, sharedCategoryId: sharedDining },
      ],
    },
    NOW,
  );
  // Riley's Dining out isn't mapped, so settling first asks where it goes.
  await setMappings(
    db,
    user,
    riley.plan,
    { import: [{ categoryId: riley.groceries, sharedCategoryId: sharedGroceries }] },
    NOW,
  );

  // Sam's chequing is fed by a Fake bank, for the e-Transfer.
  const connectionId = ulid();
  connectionAccountId = ulid();
  await db.batch([
    db.insert(s.connections).values({
      id: connectionId,
      planId: sam.plan.id,
      provider: "fake",
      providerItemId: `item-${connectionId}`,
      institutionName: "TD",
    }),
    db.insert(s.connectionAccounts).values({
      id: connectionAccountId,
      connectionId,
      providerAccountId: "scotia-chq",
      name: "Scotiabank Chequing",
      mask: "4021",
    }),
    db
      .insert(s.accountSources)
      .values({ id: ulid(), accountId: sam.chequing, connectionAccountId, activeFrom: "2026-12-01" }),
  ]);
});

describe("settling a tab", () => {
  it("shows what stops it: a settlement account, a shared category with nowhere to go", async () => {
    await spend(sam, sam.groceries, 10_000);
    const dinner = await spend(riley, riley.dining, 4_000, "2026-12-12");
    // Riley's dining isn't mapped, so the item has no shared category: Riley chooses one.
    await db.update(s.sharedItems).set({ sharedCategoryId: sharedDining }).where(eq(s.sharedItems.id, dinner));
    await addAllToDefault(sam.ctx);
    const tab = await defaultTab();
    const preview = await settlementPreview(db, sam.plan, tab.id);
    expect(preview.result.netA).toBe(3_000);
    expect(preview.problems).toEqual([
      { planId: sam.plan.id, fix: { kind: "account" }, text: "In Sam's plan, choose a settlement account." },
      {
        planId: riley.plan.id,
        fix: { kind: "category", sharedCategoryId: sharedDining },
        text: "In Riley's plan, choose a category for Dining out settlements.",
      },
      { planId: riley.plan.id, fix: { kind: "account" }, text: "In Riley's plan, choose a settlement account." },
    ]);
    await expect(settleTab(sam.ctx, tab.id, { netA: 3_000 })).rejects.toMatchObject({ code: "settle_blocked" });
  });

  it("writes a mirrored transaction in each plan, closes the tab and logs it in both", async () => {
    await setSettlementAccount(db, sam.ctx.user, sam.plan, sam.chequing, NOW);
    await setSettlementAccount(db, riley.ctx.user, riley.plan, riley.chequing, NOW);
    await setMappings(
      db,
      riley.ctx.user,
      riley.plan,
      { settlement: [{ sharedCategoryId: sharedDining, categoryId: riley.dining }] },
      NOW,
    );
    const tab = await defaultTab();
    const preview = await settlementPreview(db, riley.plan, tab.id);
    expect(preview.problems).toEqual([]);
    expect(preview.legs).toEqual([
      expect.objectContaining({
        personName: "Sam",
        payee: "Settle up: Riley",
        amount: 3_000,
        accountName: "Chequing",
        lines: [
          expect.objectContaining({ categoryId: sam.groceries, categoryName: "Groceries", amount: 5_000 }),
          expect.objectContaining({ categoryId: sam.dining, categoryName: "Dining out", amount: -2_000 }),
        ],
      }),
      expect.objectContaining({
        personName: "Riley",
        payee: "Settle up: Sam",
        amount: -3_000,
        lines: [
          expect.objectContaining({ categoryId: riley.groceries, amount: -5_000 }),
          expect.objectContaining({ categoryId: riley.dining, amount: 2_000 }),
        ],
      }),
    ]);

    // A tab that changed since the preview is refused.
    await expect(settleTab(riley.ctx, tab.id, { netA: 2_500 })).rejects.toMatchObject({ code: "settlement_changed" });
    const done = await settleTab(riley.ctx, tab.id, { netA: 3_000 });
    expect(done.summary).toBe("Settled the Everyday expenses tab: Riley owes Sam $30.00");

    const [samLeg] = await settlementRows(sam.plan.id);
    const [rileyLeg] = await settlementRows(riley.plan.id);
    expect(samLeg).toMatchObject({ amount: 3_000, date: "2026-12-15", cleared: "uncleared", accountId: sam.chequing });
    expect(rileyLeg).toMatchObject({ amount: -3_000, accountId: riley.chequing });
    expect((await db.query.tabs.findFirst({ where: eq(s.tabs.id, tab.id) }))!.status).toBe("closed");
    const samLog = await db.query.activityLog.findFirst({
      where: and(eq(s.activityLog.planId, sam.plan.id), eq(s.activityLog.action, "settlement.settle")),
    });
    expect(samLog).toMatchObject({
      summary: "Riley settled the Everyday expenses tab: Riley owes Sam $30.00",
      undoable: false,
    });
    await expectConsistent();
    // It can be looked at again from either plan, as it was settled, also once a category has another name.
    await db.update(s.categories).set({ name: "Food" }).where(eq(s.categories.id, sam.groceries));
    const past = await settlementDetails(db, sam.plan, done.value.settlementId);
    expect(past).toEqual({
      id: done.value.settlementId,
      tabName: "Everyday expenses",
      settledAt: NOW,
      spending: { from: "2026-12-10", to: "2026-12-12" },
      result: preview.result,
      legs: preview.legs,
    });
    expect(await settlementDetails(db, riley.plan, done.value.settlementId)).toEqual(past);
    await db.update(s.categories).set({ name: "Groceries" }).where(eq(s.categories.id, sam.groceries));
    await expect(settlementDetails(db, sam.plan, "nope")).rejects.toMatchObject({ code: "settlement_not_found" });
    // Settled items can't move.
    const item = (await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.tabId, tab.id) }))!;
    await expect(moveItems(sam.ctx, { itemIds: [item.id], tabId: null })).rejects.toMatchObject({
      code: "shared_settled",
    });
    await expect(settleTab(riley.ctx, tab.id, { netA: 3_000 })).rejects.toMatchObject({ code: "tab_closed" });
  });

  it("matches the e-Transfer from the bank, and undo keeps it as its own transaction to approve", async () => {
    await applyBankPage(
      {
        db,
        connectionId: (await db.query.connectionAccounts.findFirst({
          where: eq(s.connectionAccounts.id, connectionAccountId),
        }))!.connectionId,
        now: NOW,
      },
      {
        added: [
          {
            providerTxnId: "etr-1",
            providerAccountId: "scotia-chq",
            date: "2026-12-16",
            amount: 3_000,
            description: "INTERAC E-TRANSFER FROM RILEY",
            pending: false,
          },
        ],
      },
    );
    const [matched] = await settlementRows(sam.plan.id);
    expect(matched).toMatchObject({ externalId: "etr-1", cleared: "cleared", date: "2026-12-16", deletedAt: null });
    expect(await db.query.transactions.findMany({ where: eq(s.transactions.externalId, "etr-1") })).toHaveLength(1);

    // Undo from the activity entry that settled it, in Riley's plan.
    const entry = (await db.query.activityLog.findFirst({
      where: and(eq(s.activityLog.planId, riley.plan.id), eq(s.activityLog.action, "settlement.settle")),
    }))!;
    const undone = await undoActivity({ db, user: riley.ctx.user, now: NOW + 1000 }, entry.id);
    expect(undone.summary).toBe(
      "Undid the settlement of the Everyday expenses tab; the e-Transfer it matched now waits to be approved",
    );
    const [settlement] = await db.query.settlements.findMany();
    await expect(settlementDetails(db, sam.plan, settlement!.id)).rejects.toMatchObject({ code: "already_undone" });
    const bank = await db.query.transactions.findMany({ where: eq(s.transactions.externalId, "etr-1") });
    expect(bank).toEqual([
      expect.objectContaining({
        source: "bank",
        amount: 3_000,
        needsReview: true,
        deletedAt: null,
        connectionAccountId,
      }),
    ]);
    expect((await settlementRows(sam.plan.id)).every((t) => t.deletedAt !== null && t.externalId === null)).toBe(true);
    expect((await settlementRows(riley.plan.id)).every((t) => t.deletedAt !== null)).toBe(true);
    expect((await defaultTab()).status).toBe("open");
    expect((await db.query.activityLog.findFirst({ where: eq(s.activityLog.id, entry.id) }))!.undoneBy).toBe(
      undone.activityId,
    );
    await expect(undoActivity({ db, user: riley.ctx.user, now: NOW + 2000 }, entry.id)).rejects.toMatchObject({
      code: "already_undone",
    });
    await expect(redoActivity({ db, user: riley.ctx.user, now: NOW + 2000 }, entry.id)).rejects.toThrow(
      "Settle up again instead.",
    );
    await expectConsistent();
  });

  it("settling again takes the e-Transfer already waiting, so the money counts once", async () => {
    const waiting = (await db.query.transactions.findFirst({
      where: and(eq(s.transactions.externalId, "etr-1"), eq(s.transactions.source, "bank")),
    }))!;
    // Split out by the undo, it's named from the bank's text like an import.
    expect((await db.query.payees.findFirst({ where: eq(s.payees.id, waiting.payeeId!) }))!.name).not.toMatch(
      /settle up/i,
    );

    const tab = await defaultTab();
    const settled = await settleTab(riley.ctx, tab.id, { netA: 3_000 });
    expect(settled.value.matched).toBe(1);
    expect(settled.summary).toBe(
      "Settled the Everyday expenses tab: Riley owes Sam $30.00; matched the e-Transfer already in the bank",
    );
    const live = (await settlementRows(sam.plan.id)).filter((t) => t.deletedAt === null);
    expect(live).toEqual([
      expect.objectContaining({
        externalId: "etr-1",
        connectionAccountId,
        cleared: "cleared",
        date: "2026-12-16",
        amount: 3_000,
        needsReview: false,
      }),
    ]);
    expect(await db.query.transactions.findFirst({ where: eq(s.transactions.id, waiting.id) })).toMatchObject({
      deletedAt: NOW,
      externalId: null,
      connectionAccountId: null,
    });
    // Only one live transaction holds the e-Transfer.
    const holders = await db.query.transactions.findMany({ where: eq(s.transactions.externalId, "etr-1") });
    expect(holders.filter((t) => t.deletedAt === null)).toHaveLength(1);
    // Riley's side has no waiting e-Transfer, so it's written as before.
    expect((await settlementRows(riley.plan.id)).filter((t) => t.deletedAt === null)).toEqual([
      expect.objectContaining({ externalId: null, cleared: "uncleared" }),
    ]);
    await expectConsistent();

    // Undone again, the e-Transfer waits once more.
    await undoSettlement({ ...sam.ctx, now: NOW + 3000 }, settled.value.settlementId);
    const again = await db.query.transactions.findMany({
      where: and(eq(s.transactions.externalId, "etr-1"), isNull(s.transactions.deletedAt)),
    });
    expect(again).toEqual([expect.objectContaining({ source: "bank", needsReview: true })]);
    await expectConsistent();
  });

  it("settles again as a new attempt; undoing it brings back items from a newer default tab", async () => {
    const tab = await defaultTab();
    const settled = await settleTab(sam.ctx, tab.id, { netA: 3_000 });
    const attempts = await db.query.settlements.findMany({ where: eq(s.settlements.tabId, tab.id) });
    expect(attempts.map((a) => [a.attempt, a.status]).sort()).toEqual([
      [1, "undone"],
      [2, "undone"],
      [3, "done"],
    ]);

    // A new item goes on a new default tab, since the first is settled.
    const later = await spend(riley, riley.groceries, 2_000, "2026-12-14");
    await addAllToDefault(riley.ctx, "Rest of December");
    const newer = await defaultTab();
    expect(newer.name).toBe("Rest of December");
    expect(newer.id).not.toBe(tab.id);

    const undone = await undoSettlement({ ...riley.ctx, now: NOW + 5000 }, settled.value.settlementId);
    expect(undone.summary).toBe(
      "Undid the settlement of the Everyday expenses tab; the e-Transfer it matched now waits to be approved",
    );
    expect((await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.id, later) }))!.tabId).toBe(tab.id);
    expect(await db.query.tabs.findFirst({ where: eq(s.tabs.id, newer.id) })).toBeUndefined();
    await expect(undoSettlement(riley.ctx, settled.value.settlementId)).rejects.toMatchObject({
      code: "already_undone",
    });
    await expectConsistent();
  });

  it("keeps its transactions as they are in both plans, apart from what the other plan doesn't need", async () => {
    // Only groceries, so each transaction has one line and could be one side of a transfer.
    const tab = (await createTab(sam.ctx, "Camping")).value;
    const item = await spend(sam, sam.groceries, 3_600);
    await moveItems(sam.ctx, { itemIds: [item], tabId: tab.id });
    const settled = await settleTab(sam.ctx, tab.id, { netA: 1_800 });
    const live = async () => (await settlementRows(sam.plan.id)).find((t) => t.deletedAt === null)!;
    const leg = await live();
    const other = (
      await createTransaction(sam.ctx, {
        accountId: sam.chequing,
        date: "2026-12-15",
        lines: [{ categoryId: null, amount: cents(-1_800) }],
      })
    ).value;
    const change = (amount: number, categoryId = sam.groceries) =>
      updateTransaction(sam.ctx, leg.id, {
        accountId: leg.accountId,
        date: "2026-12-14",
        payee: "Riley",
        lines: [{ categoryId, amount: cents(amount) }],
      });

    const refused = { code: "settlement_transaction", message: expect.stringContaining("Undo the settlement") };
    await expect(change(4_100)).rejects.toMatchObject(refused);
    await expect(deleteTransaction(sam.ctx, leg.id)).rejects.toMatchObject(refused);
    await expect(
      bulkEdit(sam.ctx, { transactionIds: [other.id, leg.id], change: { kind: "delete" } }),
    ).rejects.toMatchObject(refused);
    await expect(
      pairAsTransfer(sam.ctx, { transactionId: other.id, otherTransactionId: leg.id }),
    ).rejects.toMatchObject(refused);
    expect(await live()).toEqual(leg);

    await change(1_800, sam.dining);
    expect(await live()).toMatchObject({ amount: 1_800, date: "2026-12-14" });
    // One changed before this was refused, or by the bank, can go back to what was settled.
    await expect(refuseSettlementChange(db, [leg], "its amount can't change", 1_800)).resolves.toBeUndefined();

    await undoSettlement(sam.ctx, settled.value.settlementId);
    expect(await live()).toBeUndefined();
    await deleteTransaction(sam.ctx, other.id);
    // With the settlement undone, nothing holds its transaction any more.
    await expect(refuseSettlementChange(db, [leg], "it can't be deleted")).resolves.toBeUndefined();
    await expectConsistent();
  });

  it("undone, its items follow what changed while it was settled", async () => {
    const connection = await db.query.connectionAccounts.findFirst({
      where: eq(s.connectionAccounts.id, connectionAccountId),
    });
    const sync = { db, connectionId: connection!.connectionId, now: NOW };
    const bought = (providerTxnId: string, amount: number) => ({
      providerTxnId,
      providerAccountId: "scotia-chq",
      date: "2026-12-13",
      amount,
      description: `BISTRO ${providerTxnId}`,
      pending: true,
    });
    await applyBankPage(sync, {
      added: [
        bought("whole", -4_000),
        bought("part", -5_000),
        bought("gone", -1_000),
        bought("same", -2_000),
        bought("renamed", -3_000),
      ],
      nextCursor: "b1",
    });
    const share = async (providerTxnId: string, sharedAmount?: number) => {
      const t = await db.query.transactions.findFirst({ where: eq(s.transactions.externalId, providerTxnId) });
      const ofIt = eq(s.transactionLines.transactionId, t!.id);
      await db.update(s.transactionLines).set({ categoryId: sam.groceries }).where(ofIt);
      const line = (await db.query.transactionLines.findFirst({ where: ofIt }))!;
      await shareLines(sam.ctx, { lineIds: [line.id], sharedAmount });
      return (await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, line.id) }))!.id;
    };
    const itemIds = [
      await share("whole"),
      await share("part", 2_000),
      await share("gone"),
      await share("same"),
      await share("renamed"),
    ];
    const tab = (await createTab(sam.ctx, "Bistro")).value;
    await moveItems(sam.ctx, { itemIds, tabId: tab.id });
    await db.batch([
      ...(await rebuildStatements(db, sam.plan.id, "2026-12")),
      accountTotalsStatement(db, sam.plan.id),
    ] as never);
    const settled = await settleTab(sam.ctx, tab.id, { netA: 6_000 });
    const onTab = async () =>
      (await db.query.sharedItems.findMany({ where: eq(s.sharedItems.tabId, tab.id) })).sort(
        (a, b) => itemIds.indexOf(a.id) - itemIds.indexOf(b.id),
      );
    const before = await onTab();

    await applyBankPage(sync, {
      added: [],
      modified: [{ ...bought("whole", -4_720), date: "2026-12-14" }, bought("part", -5_900)],
      removed: [{ providerTxnId: "gone" }],
      nextCursor: "b2",
    });
    const renamed = (await db.query.transactions.findFirst({ where: eq(s.transactions.externalId, "renamed") }))!;
    const [line] = await db.query.transactionLines.findMany({
      where: eq(s.transactionLines.transactionId, renamed.id),
    });
    await updateTransaction(sam.ctx, renamed.id, {
      accountId: renamed.accountId,
      date: "2026-12-12",
      payee: "Harbour Bistro",
      lines: [{ id: line!.id, categoryId: sam.groceries, amount: cents(-3_000) }],
    });
    expect(await onTab()).toEqual(before);

    // From the other plan too: what it reopens belongs to both.
    await undoSettlement({ ...riley.ctx, now: NOW + 1_000 }, settled.value.settlementId);
    const [whole, part, , same, edited] = before;
    expect(await onTab()).toEqual([
      { ...whole, date: "2026-12-14", originalAmount: 4_720, sharedAmount: 4_720, updatedAt: NOW + 1_000 },
      { ...part, originalAmount: 5_900, updatedAt: NOW + 1_000 },
      same,
      { ...edited, date: "2026-12-12", description: "Harbour Bistro", updatedAt: NOW + 1_000 },
    ]);
    expect((await settlementPreview(db, sam.plan, tab.id)).result.netA).toBe(5_860);
    await expectConsistent();
  });

  it("lets a settled tab's name be used again, and waits to reopen the tab until its name is free", async () => {
    const tab = (await createTab(sam.ctx, "Picnic")).value;
    await moveItems(sam.ctx, { itemIds: [await spend(sam, sam.groceries, 2_000)], tabId: tab.id });
    const { settlementId } = (await settleTab(sam.ctx, tab.id, { netA: 1_000 })).value;
    const again = (await createTab(sam.ctx, "picnic")).value;
    await expect(undoSettlement(riley.ctx, settlementId)).rejects.toMatchObject({
      code: "tab_exists",
      message: "Another open tab is called picnic. Rename that tab, then undo the settlement.",
    });
    await updateTab(sam.ctx, again.id, { name: "Next picnic" });
    await undoSettlement(riley.ctx, settlementId);
    expect(await db.query.tabs.findFirst({ where: eq(s.tabs.id, tab.id) })).toMatchObject({ status: "open" });
    await expectConsistent();
  });

  it("refuses to undo renaming or removing a tab, or redo opening one, once another open tab has its name", async () => {
    const taken = (next: string) => ({
      code: "tab_exists",
      message: `Another open tab is called lake. Rename that tab, then ${next} the change.`,
    });
    const opened = await createTab(sam.ctx, "Lake");
    const renamed = await updateTab(sam.ctx, opened.value.id, { name: "Hike" });
    const other = (await createTab(riley.ctx, "lake")).value.id;
    await expect(undoActivity(sam.ctx, renamed.activityId)).rejects.toMatchObject(taken("undo"));
    await updateTab(riley.ctx, other, { name: "Pond" });
    await undoActivity(sam.ctx, renamed.activityId);

    const removed = await updateTab(sam.ctx, opened.value.id, { remove: true });
    await updateTab(riley.ctx, other, { name: "lake" });
    await expect(undoActivity(sam.ctx, removed.activityId)).rejects.toMatchObject(taken("undo"));
    await updateTab(riley.ctx, other, { name: "Pond" });
    await undoActivity(sam.ctx, removed.activityId);

    await undoActivity(sam.ctx, opened.activityId);
    await updateTab(riley.ctx, other, { name: "lake" });
    await expect(redoActivity(sam.ctx, opened.activityId)).rejects.toMatchObject(taken("redo"));
    await updateTab(riley.ctx, other, { remove: true });
  });

  it("undoes a settlement whose transaction is reconciled", async () => {
    const tab = await defaultTab();
    const preview = await settlementPreview(db, sam.plan, tab.id);
    const settled = await settleTab(sam.ctx, tab.id, { netA: preview.result.netA });
    const leg = (await settlementRows(riley.plan.id)).find((t) => t.deletedAt === null)!;
    await db.update(s.transactions).set({ cleared: "reconciled" }).where(eq(s.transactions.id, leg.id));
    // Changed outside the app, so the stored balances are worked out again.
    await db.batch([accountTotalsStatement(db, riley.plan.id)]);
    // Not while either plan's transaction is in a closed account, whose balance would change.
    const setClosed = (closed: boolean) =>
      db.update(s.accounts).set({ closed }).where(eq(s.accounts.id, riley.chequing));
    await setClosed(true);
    await expect(undoSettlement(sam.ctx, settled.value.settlementId)).rejects.toMatchObject({ code: "account_closed" });
    await setClosed(false);
    await undoSettlement(sam.ctx, settled.value.settlementId);
    expect((await settlementRows(riley.plan.id)).filter((t) => t.deletedAt === null)).toEqual([]);
    await expectConsistent();
  });

  it("lists every settlement still in place, newest first, with only the latest 5 on Settle up", async () => {
    const before = await settlementsOf(db, pair.id);
    const made: { id: string; tabName: string; settledAt: number; netA: number }[] = [];
    for (let n = 1; n <= 7 - before.length; n++) {
      const tab = (await createTab(sam.ctx, `Trip ${n}`)).value;
      const payer = n === 2 ? riley : sam;
      await moveItems(sam.ctx, { itemIds: [await spend(payer, payer.groceries, 1_000 * n)], tabId: tab.id });
      const settledAt = NOW + n * 86_400_000;
      const netA = n === 2 ? -1_000 : 500 * n;
      const { settlementId } = (await settleTab({ ...sam.ctx, now: settledAt }, tab.id, { netA })).value;
      made.unshift({ id: settlementId, tabName: `Trip ${n}`, settledAt, netA });
    }
    expect(made.length).toBeGreaterThan(5);
    expect(await settlementsOf(db, pair.id)).toEqual([...made, ...before]);
    const view = await settleView(db, pair);
    expect(view.settled).toEqual(made.slice(0, 5));
    expect(view.moreSettled).toBe(true);

    // An undone one leaves the list. With 5 left, Settle up has them all.
    const [first, second, ...rest] = [...made, ...before];
    for (const { id } of [first!, second!]) await undoSettlement({ ...riley.ctx, now: NOW + 9 * 86_400_000 }, id);
    expect(await settlementsOf(db, pair.id)).toEqual(rest);
    expect(await settleView(db, pair)).toMatchObject({ settled: rest, moreSettled: false });
    await expectConsistent();
  });

  it("splits the full list into pages, and gives the last one when undoing leaves fewer", async () => {
    const before = (await settlementsOf(db, pair.id)).length;
    const tab = (await createTab(sam.ctx, "Paged")).value;
    // Only the list reads these, so they need no transactions.
    const made = Array.from({ length: 2 * SETTLEMENTS_PER_PAGE + 1 - before }, (_, n) => ({
      id: ulid(),
      tabId: tab.id,
      attempt: n + 1,
      status: "done" as const,
      snapshot: { result: { netA: n } },
      createdBy: sam.ctx.user.id,
      createdAt: NOW + 20 * 86_400_000 + n,
    }));
    for (const row of made) await db.insert(s.settlements).values(row);

    const all = await settlementsOf(db, pair.id);
    const first = await settlementsPage(db, pair.id, 1);
    expect(first).toEqual({ settlements: all.slice(0, SETTLEMENTS_PER_PAGE), page: 1, pages: 3 });
    const third = await settlementsPage(db, pair.id, 3);
    expect(third).toEqual({ settlements: all.slice(-1), page: 3, pages: 3 });

    await db.delete(s.settlements).where(eq(s.settlements.id, made[0]!.id));
    const left = all.filter((row) => row.id !== made[0]!.id);
    expect(await settlementsPage(db, pair.id, 3)).toEqual({
      settlements: left.slice(SETTLEMENTS_PER_PAGE),
      page: 2,
      pages: 2,
    });
    await db.delete(s.settlements).where(eq(s.settlements.tabId, tab.id));
    await db.delete(s.tabs).where(eq(s.tabs.id, tab.id));
  });

  it("reads only the tab's items and the settlement's own entries, however much is settled already", async () => {
    // A long history: 300 items on a settled tab, and 300 changes in each plan.
    const old = (await createTab(sam.ctx, "Last year")).value;
    await db.update(s.tabs).set({ status: "closed", closedAt: NOW }).where(eq(s.tabs.id, old.id));
    const transactionId = ulid();
    await db.insert(s.transactions).values({
      id: transactionId,
      planId: sam.plan.id,
      accountId: sam.chequing,
      date: "2025-12-10",
      amount: 0,
    });
    const ids = Array.from({ length: 300 }, () => ulid());
    for (let i = 0; i < ids.length; i += 6) {
      const part = ids.slice(i, i + 6);
      await db.batch([
        db.insert(s.transactionLines).values(
          part.map((id) => ({
            id,
            transactionId,
            planId: sam.plan.id,
            categoryId: sam.groceries,
            amount: 0,
            month: "2025-12",
          })),
        ),
        db.insert(s.sharedItems).values(
          part.map((id) => ({
            id,
            sharingPairId: pair.id,
            lineId: id,
            payerPlanId: sam.plan.id,
            date: "2025-12-10",
            description: "Shop",
            originalAmount: 0,
            sharedAmount: 0,
            payerShareBps: 5_000,
            sharedCategoryId: sharedGroceries,
            tabId: old.id,
          })),
        ),
        ...[sam, riley].map((side) =>
          db.insert(s.activityLog).values(
            part.map((id, n) => ({
              id: ulid(),
              householdId: side.plan.householdId,
              planId: side.plan.id,
              at: NOW - 1_000 * (i + n + 1),
              action: "settlement.settle",
              summary: "Settled",
              undo: { changes: [], linkedTo: id },
            })),
          ),
        ),
      ]);
    }

    const tab = (await createTab(sam.ctx, "Ski trip")).value;
    await moveItems(sam.ctx, { itemIds: [await spend(sam, sam.groceries, 5_000)], tabId: tab.id });
    const noted = readsNoted();
    const now = NOW + 60_000;
    await settlementPreview(noted.db, sam.plan, tab.id);
    const settled = await settleTab({ ...sam.ctx, db: noted.db, now }, tab.id, { netA: 2_500 });
    await settlementDetails(noted.db, sam.plan, settled.value.settlementId);
    const undone = await undoSettlement({ ...sam.ctx, db: noted.db, now: now + 1_000 }, settled.value.settlementId);

    // The preview, settling, the receipt, and when undoing, what's on a newer default tab and what the bank changed.
    expect(noted.of("shared_items")).toHaveLength(5);
    expect(Math.max(...noted.of("shared_items"))).toBeLessThan(10);
    expect(noted.of("activity_log")).toHaveLength(1);
    expect(Math.max(...noted.of("activity_log"))).toBeLessThan(10);
    // It's still the entry that settled it that's marked undone.
    const entry = await db.query.activityLog.findFirst({ where: eq(s.activityLog.id, settled.activityId) });
    expect(entry!.undoneBy).toBe(undone.activityId);

    // Removing a tab: checking that it's empty, then deleting its row, when SQLite checks that no item is on it.
    const empty = (await createTab(sam.ctx, "Cabin")).value;
    const removing = readsNoted();
    await updateTab({ ...sam.ctx, db: removing.db }, empty.id, { remove: true });
    expect(removing.of("shared_items")).toHaveLength(1);
    expect(Math.max(...removing.of("shared_items"))).toBeLessThan(10);
    expect(removing.deleting("tabs")).toHaveLength(1);
    expect(Math.max(...removing.deleting("tabs"))).toBeLessThan(10);

    // Undoing a new tab deletes its row too.
    const unwanted = await createTab(sam.ctx, "Boat");
    const undoing = readsNoted();
    await undoActivity({ ...sam.ctx, db: undoing.db }, unwanted.activityId);
    expect(undoing.deleting("tabs")).toHaveLength(1);
    expect(Math.max(...undoing.deleting("tabs"))).toBeLessThan(10);
  });
});
