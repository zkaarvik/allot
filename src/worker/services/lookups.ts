/** Reads that several services share. Each one checks the row belongs to the plan being changed. */
import { and, eq, isNull } from "drizzle-orm";
import * as s from "../../db/schema";
import { among, checked } from "../chunks";
import type { Db } from "../env";
import { created, type RowChange } from "./changes";
import { invalid, notFound } from "./errors";
import { newId } from "./write";

/**
 * Finds an account of the plan, for `accountFrom`. Like the other `…Read`s here, it's not run yet, so it can be
 * read together with other things.
 */
export const accountRead = (db: Db, planId: string, accountId: string) =>
  db
    .select()
    .from(s.accounts)
    .where(and(eq(s.accounts.id, accountId), eq(s.accounts.planId, planId)));

export function accountFrom([account]: s.Account[]): s.Account {
  if (!account) throw notFound("account_not_found", "This account isn't in the plan.");
  return account;
}

export const accountInPlan = async (db: Db, planId: string, accountId: string) =>
  accountFrom(await accountRead(db, planId, accountId));

export const categoryNotFound = () => notFound("category_not_found", "This category isn't in the plan.");

/** Finds a category of the plan. Not run yet, so it can be read together with other things. */
export const categoryRead = (db: Db, planId: string, categoryId: string) =>
  db
    .select()
    .from(s.categories)
    .where(and(eq(s.categories.id, categoryId), eq(s.categories.planId, planId), isNull(s.categories.deletedAt)));

export async function categoryInPlan(db: Db, planId: string, categoryId: string): Promise<s.Category> {
  const [category] = await categoryRead(db, planId, categoryId);
  if (!category) throw categoryNotFound();
  return category;
}

/** Which of these are categories of the plan, in one query however many there are. Null when there are none to find. */
export const categoriesRead = (db: Db, planId: string, categoryIds: readonly string[]) =>
  categoryIds.length === 0
    ? null
    : db
        .select({ id: s.categories.id })
        .from(s.categories)
        .where(
          and(
            among(s.categories.id, [...new Set(categoryIds)]),
            checked(s.categories.planId, planId),
            isNull(s.categories.deletedAt),
          ),
        );

export async function groupInPlan(db: Db, planId: string, groupId: string): Promise<s.CategoryGroup> {
  const group = await db.query.categoryGroups.findFirst({
    where: and(
      eq(s.categoryGroups.id, groupId),
      eq(s.categoryGroups.planId, planId),
      isNull(s.categoryGroups.deletedAt),
    ),
  });
  if (!group) throw notFound("group_not_found", "This category group isn't in the plan.");
  return group;
}

/** Finds a transaction of the plan that isn't deleted, for `transactionFrom`. */
export const transactionRead = (db: Db, planId: string, transactionId: string) =>
  db
    .select()
    .from(s.transactions)
    .where(
      and(eq(s.transactions.id, transactionId), eq(s.transactions.planId, planId), isNull(s.transactions.deletedAt)),
    );

export function transactionFrom([transaction]: s.Transaction[]): s.Transaction {
  if (!transaction) throw notFound("transaction_not_found", "This transaction isn't in the plan.");
  return transaction;
}

export const transactionInPlan = async (db: Db, planId: string, transactionId: string) =>
  transactionFrom(await transactionRead(db, planId, transactionId));

/** A row's timestamps for a write at `now`. */
export const stamp = (now: number) => ({ createdAt: now, updatedAt: now });

/** Finds the payee with this name, for `payeeFrom`. Names are trimmed; matching is exact. Null without a name. */
export function payeeRead(db: Db, planId: string, name: string | null | undefined) {
  const trimmed = name?.trim();
  if (!trimmed) return null;
  return db
    .select({ id: s.payees.id })
    .from(s.payees)
    .where(and(eq(s.payees.planId, planId), eq(s.payees.name, trimmed)));
}

/** The payee `payeeRead` found, or one described as created. */
export function payeeFrom(
  [existing]: { id: string }[],
  planId: string,
  name: string | null | undefined,
  now: number,
): { payeeId: string | null; changes: RowChange[] } {
  const trimmed = name?.trim();
  if (!trimmed) return { payeeId: null, changes: [] };
  if (existing) return { payeeId: existing.id, changes: [] };
  const payee = { id: newId(now), planId, name: trimmed, ynabId: null, ...stamp(now) };
  return { payeeId: payee.id, changes: [created("payees", payee)] };
}

export const payeeNamed = async (db: Db, planId: string, name: string | null | undefined, now: number) =>
  payeeFrom((await payeeRead(db, planId, name)) ?? [], planId, name, now);

/** The group the app manages for income, existing or described as created. */
async function systemGroup(db: Db, planId: string, system: "income", now: number) {
  const existing = await db.query.categoryGroups.findFirst({
    where: and(eq(s.categoryGroups.planId, planId), eq(s.categoryGroups.system, system)),
  });
  if (existing) return { groupId: existing.id, changes: [] as RowChange[] };
  const group = {
    id: newId(now),
    planId,
    name: "Income",
    sort: 1_000_000,
    hidden: false,
    system,
    deletedAt: null,
    ...stamp(now),
  };
  return { groupId: group.id, changes: [created("category_groups", group)] };
}

/** The plan's income category (lines in it go to "Waiting for a job"), existing or described as created. */
export async function incomeCategory(db: Db, planId: string, now: number) {
  const existing = await db.query.categories.findFirst({
    where: and(eq(s.categories.planId, planId), eq(s.categories.role, "income")),
  });
  if (existing) return { categoryId: existing.id, changes: [] as RowChange[] };
  const group = await systemGroup(db, planId, "income", now);
  const category = newCategory({ planId, groupId: group.groupId, name: "Income", role: "income" }, now);
  return { categoryId: category.id, changes: [...group.changes, created("categories", category)] };
}

export function newCategory(
  fields: { planId: string; groupId: string; name: string; role?: s.Category["role"]; sort?: number },
  now: number,
): s.Category {
  return {
    id: newId(now),
    planId: fields.planId,
    groupId: fields.groupId,
    name: fields.name,
    role: fields.role ?? "spending",
    sort: fields.sort ?? 0,
    hidden: false,
    deletedAt: null,
    monthlyTarget: null,
    ynabId: null,
    ...stamp(now),
  };
}

/** The rows whose position changes when they're put in `ids` order, numbered from 0. */
export function reorder<T extends { id: string; sort: number; updatedAt: number }>(
  rows: T[],
  ids: string[],
  now: number,
): [T, T][] {
  const known = new Set(rows.map((r) => r.id));
  if (ids.length !== rows.length || new Set(ids).size !== ids.length || ids.some((id) => !known.has(id))) {
    throw invalid("order_mismatch", "The order has to list each item once. Reload and try again.");
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id, sort) => {
    const before = byId.get(id) as T;
    return before.sort === sort ? [] : [[before, { ...before, sort, updatedAt: now }] as [T, T]];
  });
}
