/**
 * The Settle up screen's read (product plan §6.2–6.3): the plan's sharing pair, the To share list
 * from both plans, and every open tab with its items. Who owes whom is worked out from these with
 * `domain/settlement.ts`, on the client for the live summary and on the Worker when settling.
 */
import { and, asc, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { unsettledIn } from "./owed";

/** Every shared item the screen shows, with where it came from in the payer's plan. */
async function itemRows(db: Db, pairId: string) {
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
    .where(unsettledIn(sql`p.id = ${pairId}`))
    .orderBy(asc(s.sharedItems.date), asc(s.sharedItems.id));
}

/** How many settlements Settle up shows. The rest are on a page of their own. */
const RECENT = 5;

const inPlace = (pairId: string) => and(eq(s.tabs.sharingPairId, pairId), eq(s.settlements.status, "done"));

/** The pair's settlements still in place, newest first, which either plan can undo. */
export const settlementsOf = (db: Db, pairId: string) =>
  db
    .select({
      id: s.settlements.id,
      tabName: s.tabs.name,
      settledAt: s.settlements.createdAt,
      /** What plan A was owed. Taken out here, as the snapshot also has every item. */
      netA: sql<number>`json_extract(${s.settlements.snapshot}, '$.result.netA')`,
    })
    .from(s.settlements)
    .innerJoin(s.tabs, eq(s.tabs.id, s.settlements.tabId))
    .where(inPlace(pairId))
    .orderBy(desc(s.settlements.createdAt), desc(s.settlements.id));

/** How many settlements are on each page of the full list. */
export const SETTLEMENTS_PER_PAGE = 25;

/** One page of the pair's settlements, from 1. Past the end, it's the last page, since undoing can leave fewer. */
export async function settlementsPage(db: Db, pairId: string, asked: number) {
  const read = (page: number) =>
    settlementsOf(db, pairId)
      .limit(SETTLEMENTS_PER_PAGE)
      .offset((page - 1) * SETTLEMENTS_PER_PAGE);
  const [[total], settlements] = await Promise.all([
    db
      .select({ n: count() })
      .from(s.settlements)
      .innerJoin(s.tabs, eq(s.tabs.id, s.settlements.tabId))
      .where(inPlace(pairId)),
    read(asked),
  ]);
  const pages = Math.max(1, Math.ceil(total!.n / SETTLEMENTS_PER_PAGE));
  if (asked > pages) return { settlements: await read(pages), page: pages, pages };
  return { settlements, page: asked, pages };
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
    itemRows(db, pair.id),
    // One more than it shows, which says whether there are others.
    settlementsOf(db, pair.id).limit(RECENT + 1),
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
    /** The latest settlements. */
    settled: settled.slice(0, RECENT),
    /** Whether there are older ones. */
    moreSettled: settled.length > RECENT,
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
