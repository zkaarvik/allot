/**
 * Setting up shared expenses (product plan §6, technical design §11): the pair of plans that share,
 * their usual split, each plan's settlement account, the shared categories, and how each plan's own
 * categories map to them. None of it moves money, so these writes are logged but not undoable, like
 * the plan's other settings.
 */
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { ulid } from "ulid";
import { FULL_BPS, validateShareBps } from "../../domain/settlement";
import { DEFAULT_TAB_NAME } from "../../domain/tabs";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { conflict, invalid, notFound } from "./errors";

export interface SharingSetup {
  pairs: (s.SharingPair & { defaultTabId: string | null })[];
  sharedCategories: s.SharedCategory[];
  mappings: { planId: string; kind: s.SharedMappingKind; categoryId: string; sharedCategoryId: string }[];
  settlementAccounts: Record<string, string | null>;
}

/** Everything the Settings screen shows about sharing, for the user's household. */
export async function sharingSetup(db: Db, householdId: string): Promise<SharingSetup> {
  const [pairs, sharedCategories, planRows] = await Promise.all([
    db
      .select()
      .from(s.sharingPairs)
      .where(eq(s.sharingPairs.householdId, householdId))
      .orderBy(asc(s.sharingPairs.createdAt)),
    db
      .select()
      .from(s.sharedCategories)
      .where(eq(s.sharedCategories.householdId, householdId))
      .orderBy(asc(s.sharedCategories.name)),
    db
      .select({ id: s.plans.id, settlementAccountId: s.plans.settlementAccountId })
      .from(s.plans)
      .where(eq(s.plans.householdId, householdId)),
  ]);
  const planIds = planRows.map((p) => p.id);
  const pairIds = pairs.map((p) => p.id);
  const [defaultTabs, mappings] = await Promise.all([
    pairIds.length === 0
      ? []
      : db
          .select({ id: s.tabs.id, pairId: s.tabs.sharingPairId })
          .from(s.tabs)
          .where(and(inArray(s.tabs.sharingPairId, pairIds), eq(s.tabs.isDefault, true), eq(s.tabs.status, "open"))),
    planIds.length === 0
      ? []
      : db
          .select({
            planId: s.sharedCategoryMappings.planId,
            kind: s.sharedCategoryMappings.kind,
            categoryId: s.sharedCategoryMappings.categoryId,
            sharedCategoryId: s.sharedCategoryMappings.sharedCategoryId,
          })
          .from(s.sharedCategoryMappings)
          .innerJoin(s.categories, eq(s.categories.id, s.sharedCategoryMappings.categoryId))
          .where(and(inArray(s.sharedCategoryMappings.planId, planIds), isNull(s.categories.deletedAt))),
  ]);
  return {
    pairs: pairs.map((pair) => ({ ...pair, defaultTabId: defaultTabs.find((t) => t.pairId === pair.id)?.id ?? null })),
    sharedCategories,
    mappings,
    settlementAccounts: Object.fromEntries(planRows.map((p) => [p.id, p.settlementAccountId])),
  };
}

function logEntry(user: s.User, now: number, action: string, summary: string, planId: string | null = null) {
  return {
    id: ulid(now),
    householdId: user.householdId,
    planId,
    actorUserId: user.id,
    at: now,
    action,
    summary,
    undo: { changes: [] },
    undoable: false,
  };
}

async function householdPlan(db: Db, user: s.User, planId: string): Promise<s.Plan> {
  const plan = await db.query.plans.findFirst({
    where: and(eq(s.plans.id, planId), eq(s.plans.householdId, user.householdId)),
  });
  if (!plan) throw notFound("plan_not_found", "This plan doesn't exist in your household.");
  return plan;
}

/**
 * Makes two plans share expenses, with a default tab. Both plans must be in the same currency, since
 * Allot never converts and a settlement is one amount in both plans.
 */
export async function createPair(
  db: Db,
  user: s.User,
  input: { planAId: string; planBId: string },
  now = Date.now(),
): Promise<s.SharingPair> {
  if (input.planAId === input.planBId)
    throw invalid("same_plan", "A plan can't share expenses with itself. Choose two plans.");
  const [a, b] = await Promise.all([householdPlan(db, user, input.planAId), householdPlan(db, user, input.planBId)]);
  if (a.currency !== b.currency) {
    throw invalid(
      "currency_mismatch",
      `${a.name} is in ${a.currency} and ${b.name} in ${b.currency}. Plans that share expenses need the same currency, because Allot doesn't convert.`,
    );
  }
  const existing = await db.query.sharingPairs.findFirst({
    where: or(
      and(eq(s.sharingPairs.planAId, a.id), eq(s.sharingPairs.planBId, b.id)),
      and(eq(s.sharingPairs.planAId, b.id), eq(s.sharingPairs.planBId, a.id)),
    ),
  });
  if (existing) throw conflict("pair_exists", `${a.name} and ${b.name} already share expenses.`);
  const pair: s.SharingPair = {
    id: ulid(now),
    householdId: user.householdId,
    planAId: a.id,
    planBId: b.id,
    usualSplitPlanId: null,
    usualSplitBps: FULL_BPS / 2,
    createdAt: now,
    updatedAt: now,
  };
  await db.batch([
    db.insert(s.sharingPairs).values(pair),
    db.insert(s.tabs).values({
      id: ulid(now + 1),
      sharingPairId: pair.id,
      name: DEFAULT_TAB_NAME,
      isDefault: true,
      status: "open",
      createdAt: now,
      updatedAt: now,
    }),
    db.insert(s.activityLog).values(logEntry(user, now, "sharing.pair", `${a.name} and ${b.name} share expenses now`)),
  ]);
  return pair;
}

/** The pair's usual split: `planId`'s share in basis points, or 50/50 with no plan named. */
export async function updatePair(
  db: Db,
  user: s.User,
  pairId: string,
  input: { usualSplitPlanId: string | null; usualSplitBps: number },
  now = Date.now(),
): Promise<s.SharingPair> {
  const pair = await db.query.sharingPairs.findFirst({
    where: and(eq(s.sharingPairs.id, pairId), eq(s.sharingPairs.householdId, user.householdId)),
  });
  if (!pair) throw notFound("pair_not_found", "These plans don't share expenses.");
  if (
    input.usualSplitPlanId !== null &&
    input.usualSplitPlanId !== pair.planAId &&
    input.usualSplitPlanId !== pair.planBId
  ) {
    throw invalid("plan_not_in_pair", "The usual split has to name one of the two plans that share.");
  }
  if (!validateShareBps(input.usualSplitBps)) throw invalid("share_invalid", "A share is between 0% and 100%.");
  // 50/50 is stored one way, whichever plan was named.
  const half = input.usualSplitPlanId === null || input.usualSplitBps === FULL_BPS / 2;
  const after = {
    ...pair,
    usualSplitPlanId: half ? null : input.usualSplitPlanId,
    usualSplitBps: half ? FULL_BPS / 2 : input.usualSplitBps,
    updatedAt: now,
  };
  const named = after.usualSplitPlanId ? await householdPlan(db, user, after.usualSplitPlanId) : null;
  await db.batch([
    db
      .update(s.sharingPairs)
      .set({ usualSplitPlanId: after.usualSplitPlanId, usualSplitBps: after.usualSplitBps, updatedAt: now })
      .where(eq(s.sharingPairs.id, pair.id)),
    db
      .insert(s.activityLog)
      .values(
        logEntry(
          user,
          now,
          "sharing.split",
          named ? `The usual split is ${after.usualSplitBps / 100}% for ${named.name}` : "The usual split is 50/50",
        ),
      ),
  ]);
  return after;
}

/** The budget account a plan's settlement transactions go into (null clears it). */
export async function setSettlementAccount(
  db: Db,
  user: s.User,
  plan: s.Plan,
  accountId: string | null,
  now = Date.now(),
): Promise<string | null> {
  let summary = `${plan.name} has no settlement account`;
  if (accountId !== null) {
    const account = await db.query.accounts.findFirst({
      where: and(eq(s.accounts.id, accountId), eq(s.accounts.planId, plan.id)),
    });
    if (!account) throw notFound("account_not_found", "This account isn't in the plan.");
    if (!account.onBudget)
      throw invalid(
        "account_tracking",
        `${account.name} is a tracking account. Settlements go into a budget account, normally chequing.`,
      );
    if (account.closed) throw invalid("account_closed", `${account.name} is closed.`);
    summary = `Settlements go into ${account.name}`;
  }
  await db.batch([
    db.update(s.plans).set({ settlementAccountId: accountId, updatedAt: now }).where(eq(s.plans.id, plan.id)),
    db.insert(s.activityLog).values(logEntry(user, now, "sharing.settlement_account", summary, plan.id)),
  ]);
  return accountId;
}

const sameName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

async function checkNameFree(db: Db, householdId: string, name: string, exceptId?: string) {
  const others = await db
    .select({ id: s.sharedCategories.id, name: s.sharedCategories.name })
    .from(s.sharedCategories)
    .where(eq(s.sharedCategories.householdId, householdId));
  const taken = others.find((c) => c.id !== exceptId && sameName(c.name, name));
  if (taken) throw conflict("shared_category_exists", `There's already a shared category called ${taken.name}.`);
}

/** Adds shared categories by name, skipping none: each name must be free. */
export async function createSharedCategories(
  db: Db,
  user: s.User,
  names: readonly string[],
  now = Date.now(),
): Promise<s.SharedCategory[]> {
  const unique = names.filter((name, i) => names.findIndex((other) => sameName(other, name)) === i);
  for (const name of unique) await checkNameFree(db, user.householdId, name);
  const rows: s.SharedCategory[] = unique.map((name, i) => ({
    id: ulid(now + i),
    householdId: user.householdId,
    name,
    archived: false,
    createdAt: now,
    updatedAt: now,
  }));
  if (rows.length === 0) return [];
  await db.batch([
    db.insert(s.sharedCategories).values(rows),
    db
      .insert(s.activityLog)
      .values(
        logEntry(
          user,
          now,
          "sharing.category_create",
          `Added shared ${rows.length === 1 ? "category" : "categories"} ${rows.map((r) => r.name).join(", ")}`,
        ),
      ),
  ]);
  return rows;
}

/** Renames or archives a shared category. Archived ones stay on items already shared in them. */
export async function updateSharedCategory(
  db: Db,
  user: s.User,
  id: string,
  input: { name?: string | undefined; archived?: boolean | undefined },
  now = Date.now(),
): Promise<s.SharedCategory> {
  const category = await db.query.sharedCategories.findFirst({
    where: and(eq(s.sharedCategories.id, id), eq(s.sharedCategories.householdId, user.householdId)),
  });
  if (!category) throw notFound("shared_category_not_found", "This shared category doesn't exist.");
  if (input.name !== undefined && input.name !== category.name)
    await checkNameFree(db, user.householdId, input.name, id);
  const after = {
    ...category,
    name: input.name ?? category.name,
    archived: input.archived ?? category.archived,
    updatedAt: now,
  };
  const summary =
    after.archived !== category.archived
      ? `${after.archived ? "Archived" : "Restored"} the shared category ${after.name}`
      : `Renamed the shared category ${category.name} to ${after.name}`;
  await db.batch([
    db
      .update(s.sharedCategories)
      .set({ name: after.name, archived: after.archived, updatedAt: now })
      .where(eq(s.sharedCategories.id, id)),
    db.insert(s.activityLog).values(logEntry(user, now, "sharing.category_update", summary)),
  ]);
  return after;
}

export interface MappingChanges {
  /** The plan's category → the shared category its shared lines count in (null: not mapped). */
  import?: { categoryId: string; sharedCategoryId: string | null }[] | undefined;
  /** The shared category → the plan's category its settlement lines go into (null: not mapped). */
  settlement?: { sharedCategoryId: string; categoryId: string | null }[] | undefined;
}

/** Changes some of a plan's mappings; the ones not named stay as they are. */
export async function setMappings(
  db: Db,
  user: s.User,
  plan: s.Plan,
  changes: MappingChanges,
  now = Date.now(),
): Promise<number> {
  const imports = changes.import ?? [];
  const settles = changes.settlement ?? [];
  const categoryIds = [
    ...new Set([...imports.map((m) => m.categoryId), ...settles.flatMap((m) => (m.categoryId ? [m.categoryId] : []))]),
  ];
  const sharedIds = [
    ...new Set([
      ...imports.flatMap((m) => (m.sharedCategoryId ? [m.sharedCategoryId] : [])),
      ...settles.map((m) => m.sharedCategoryId),
    ]),
  ];

  const [own, shared] = await Promise.all([
    categoryIds.length === 0
      ? []
      : db
          .select({ id: s.categories.id, role: s.categories.role })
          .from(s.categories)
          .where(
            and(
              inArray(s.categories.id, categoryIds),
              eq(s.categories.planId, plan.id),
              isNull(s.categories.deletedAt),
            ),
          ),
    sharedIds.length === 0
      ? []
      : db
          .select({ id: s.sharedCategories.id })
          .from(s.sharedCategories)
          .where(and(inArray(s.sharedCategories.id, sharedIds), eq(s.sharedCategories.householdId, user.householdId))),
  ]);
  const spending = new Set(own.filter((c) => c.role === "spending").map((c) => c.id));
  for (const id of categoryIds)
    if (!spending.has(id))
      throw invalid("category_not_mappable", "Only the plan's own spending categories can be matched to shared ones.");
  if (shared.length !== sharedIds.length)
    throw notFound("shared_category_not_found", "One of the shared categories doesn't exist.");

  const m = s.sharedCategoryMappings;
  const statements = [
    ...imports.flatMap(({ categoryId, sharedCategoryId }) => [
      db.delete(m).where(and(eq(m.planId, plan.id), eq(m.kind, "import"), eq(m.categoryId, categoryId))),
      ...(sharedCategoryId
        ? [
            db.insert(m).values({
              planId: plan.id,
              kind: "import",
              categoryId,
              sharedCategoryId,
              createdAt: now,
              updatedAt: now,
            }),
          ]
        : []),
    ]),
    ...settles.flatMap(({ sharedCategoryId, categoryId }) => [
      db
        .delete(m)
        .where(and(eq(m.planId, plan.id), eq(m.kind, "settlement"), eq(m.sharedCategoryId, sharedCategoryId))),
      ...(categoryId
        ? [
            db.insert(m).values({
              planId: plan.id,
              kind: "settlement",
              categoryId,
              sharedCategoryId,
              createdAt: now,
              updatedAt: now,
            }),
          ]
        : []),
    ]),
  ];
  const count = imports.length + settles.length;
  if (count === 0) return 0;
  await db.batch([
    db
      .insert(s.activityLog)
      .values(
        logEntry(
          user,
          now,
          "sharing.mappings",
          `Changed ${count} shared category ${count === 1 ? "match" : "matches"} in ${plan.name}`,
          plan.id,
        ),
      ),
    ...statements,
  ]);
  return count;
}
