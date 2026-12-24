/**
 * The Settle up screen's read (product plan §6.2–6.3): the plan's sharing pair, the To share list
 * from both plans, and every open tab with its items. Who owes whom is worked out from these with
 * `domain/settlement.ts`, on the client for the live summary and on the Worker when settling.
 */
import { and, asc, count, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import * as s from "../../db/schema";
import type { Db } from "../env";

/** Every shared item the screen shows, with where it came from in the payer's plan. */
async function itemRows(db: Db, pairId: string, openTabIds: string[]) {
  const category = alias(s.categories, "own_category");
  return db
    .select({
      id: s.sharedItems.id,
      payerPlanId: s.sharedItems.payerPlanId,
      date: s.sharedItems.date,
      description: s.sharedItems.description,
      originalAmount: s.sharedItems.originalAmount,
      sharedAmount: s.sharedItems.sharedAmount,
      payerShareBps: s.sharedItems.payerShareBps,
      sharedCategoryId: s.sharedItems.sharedCategoryId,
      tabId: s.sharedItems.tabId,
      lineId: s.sharedItems.lineId,
      transactionId: s.transactionLines.transactionId,
      accountName: s.accounts.name,
      categoryName: category.name,
      updatedAt: s.sharedItems.updatedAt,
    })
    .from(s.sharedItems)
    .leftJoin(s.transactionLines, eq(s.transactionLines.id, s.sharedItems.lineId))
    .leftJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
    .leftJoin(s.accounts, eq(s.accounts.id, s.transactions.accountId))
    .leftJoin(category, eq(category.id, s.transactionLines.categoryId))
    .where(
      and(
        eq(s.sharedItems.sharingPairId, pairId),
        openTabIds.length > 0
          ? or(isNull(s.sharedItems.tabId), inArray(s.sharedItems.tabId, openTabIds))
          : isNull(s.sharedItems.tabId),
      ),
    )
    .orderBy(asc(s.sharedItems.date), asc(s.sharedItems.id));
}

/** The Settle up screen for a plan, or null when it doesn't share expenses. */
export async function settleView(db: Db, pair: s.SharingPair) {
  const [plans, tabs, sharedCategories] = await Promise.all([
    db
      .select({
        id: s.plans.id,
        name: s.plans.name,
        personName: s.plans.personName,
        currency: s.plans.currency,
        settlementAccountId: s.plans.settlementAccountId,
      })
      .from(s.plans)
      .where(inArray(s.plans.id, [pair.planAId, pair.planBId])),
    db
      .select({ id: s.tabs.id, name: s.tabs.name, isDefault: s.tabs.isDefault })
      .from(s.tabs)
      .where(and(eq(s.tabs.sharingPairId, pair.id), eq(s.tabs.status, "open")))
      .orderBy(asc(s.tabs.createdAt)),
    db
      .select({ id: s.sharedCategories.id, name: s.sharedCategories.name, archived: s.sharedCategories.archived })
      .from(s.sharedCategories)
      .where(eq(s.sharedCategories.householdId, pair.householdId))
      .orderBy(asc(s.sharedCategories.name)),
  ]);
  const [items, settled] = await Promise.all([
    itemRows(
      db,
      pair.id,
      tabs.map((t) => t.id),
    ),
    db
      .select({
        id: s.settlements.id,
        tabName: s.tabs.name,
        settledAt: s.settlements.createdAt,
        snapshot: s.settlements.snapshot,
      })
      .from(s.settlements)
      .innerJoin(s.tabs, eq(s.tabs.id, s.settlements.tabId))
      .where(and(eq(s.tabs.sharingPairId, pair.id), eq(s.settlements.status, "done")))
      .orderBy(desc(s.settlements.createdAt))
      .limit(5),
  ]);
  const planA = plans.find((p) => p.id === pair.planAId)!;
  const planB = plans.find((p) => p.id === pair.planBId)!;
  return {
    pair: { id: pair.id, usualSplitPlanId: pair.usualSplitPlanId, usualSplitBps: pair.usualSplitBps },
    planA,
    planB,
    sharedCategories,
    toShare: items.filter((i) => i.tabId === null),
    tabs: tabs.map((tab) => ({ ...tab, items: items.filter((i) => i.tabId === tab.id) })),
    /** The latest settlements still in place, newest first, which either plan can undo. */
    settled: settled.map(({ snapshot, ...row }) => ({
      ...row,
      netA: (snapshot as { result: { netA: number } }).result.netA,
    })),
  };
}

/** How many items wait in the To share list, for the count in the navigation. */
export async function toShareCount(db: Db, pairId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(s.sharedItems)
    .where(and(eq(s.sharedItems.sharingPairId, pairId), isNull(s.sharedItems.tabId)));
  return row?.n ?? 0;
}
