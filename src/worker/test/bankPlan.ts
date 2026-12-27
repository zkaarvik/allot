/** A plan fed by a bank, for the tests of approving, remembered payees and importing a file. */
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { ulid } from "ulid";
import { expect } from "vitest";
import type { BankTxn } from "../../domain/bank/types";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { createAccount } from "../services/accounts";
import { createCategory, createGroup } from "../services/categories";
import { rebuildStatements } from "../services/totals";
import type { WriteContext } from "../services/write";

export const db = drizzle(env.DB, { schema: s });

/** 1 p.m. on Dec 15, 2026 in Vancouver. */
export const NOW = Date.UTC(2026, 11, 15, 21);
export const TODAY = "2026-12-15";

/** A plan with Scotiabank chequing and a Scotiabank Visa, both fed by one Fake bank link from Dec 1, and an RRSP to track (made-up data). */
export async function setup() {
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
  const ctx: WriteContext = { db, user, planId, now: NOW };
  const group = (await createGroup(ctx, { name: "Everyday" })).value;
  const groceries = (await createCategory(ctx, { groupId: group.id, name: "Groceries" })).value.id;
  const dining = (await createCategory(ctx, { groupId: group.id, name: "Dining out" })).value.id;
  const chequing = (
    await createAccount(ctx, {
      name: "Scotiabank chequing",
      kind: "chequing",
      startingBalance: cents(500_000),
      date: "2026-11-01",
    })
  ).value.id;
  const visa = (
    await createAccount(ctx, {
      name: "Scotiabank Visa",
      kind: "credit_card",
      startingBalance: cents(-60_000),
      date: "2026-11-01",
    })
  ).value.id;
  const rrsp = (
    await createAccount(ctx, {
      name: "RRSP",
      kind: "investment",
      onBudget: false,
      startingBalance: cents(0),
      date: "2026-11-01",
    })
  ).value.id;

  const connectionId = ulid();
  const feeds = [
    { accountId: chequing, providerAccountId: "scotia-chq" },
    { accountId: visa, providerAccountId: "td-visa" },
    { accountId: rrsp, providerAccountId: "td-rrsp" },
  ].map((f) => ({ ...f, connectionAccountId: ulid() }));
  await db.batch([
    db.insert(s.connections).values({
      id: connectionId,
      planId,
      provider: "fake",
      providerItemId: `item-${connectionId}`,
      institutionName: "TD",
    }),
    ...feeds.flatMap((f) => [
      db.insert(s.connectionAccounts).values({
        id: f.connectionAccountId,
        connectionId,
        providerAccountId: f.providerAccountId,
        name: f.providerAccountId,
      }),
      db.insert(s.accountSources).values({
        id: ulid(),
        accountId: f.accountId,
        connectionAccountId: f.connectionAccountId,
        activeFrom: "2026-12-01",
      }),
    ]),
  ]);
  const sync = { db, connectionId, now: NOW };
  return { ctx, planId, chequing, visa, rrsp, groceries, dining, sync };
}

/** The plan from `setup`, sharing with a second plan at 60% for itself, Groceries mapped to a shared Groceries. */
export async function sharingSetup() {
  const base = await setup();
  const plan = await db.query.plans.findFirst({ where: eq(s.plans.id, base.planId) });
  const otherId = ulid();
  const pairId = ulid();
  const sharedGroceries = ulid();
  await db.batch([
    db
      .insert(s.plans)
      .values({ id: otherId, householdId: plan!.householdId, name: "Riley's plan", personName: "Riley" }),
    db.insert(s.sharingPairs).values({
      id: pairId,
      householdId: plan!.householdId,
      planAId: base.planId,
      planBId: otherId,
      usualSplitPlanId: base.planId,
      usualSplitBps: 6000,
    }),
    db.insert(s.sharedCategories).values({ id: sharedGroceries, householdId: plan!.householdId, name: "Groceries" }),
    db
      .insert(s.sharedCategoryMappings)
      .values({ planId: base.planId, kind: "import", categoryId: base.groceries, sharedCategoryId: sharedGroceries }),
  ]);
  return { ...base, pairId, sharedGroceries };
}

export const txn = (providerTxnId: string, over: Partial<BankTxn> = {}): BankTxn => ({
  providerTxnId,
  providerAccountId: "scotia-chq",
  date: "2026-12-10",
  amount: -4217,
  description: "SAVE ON FOODS #912",
  merchantName: "Save-On-Foods",
  pending: false,
  ...over,
});

/** The stored totals equal a rebuild from scratch. */
export async function expectConsistent(planId: string) {
  expect(await rebuildStatements(db, planId, "2026-12")).toHaveLength(0);
}
