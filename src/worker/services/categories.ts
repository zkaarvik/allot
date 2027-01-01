/** Category groups and categories. Payment and income categories are managed by the app. */
import { and, eq, inArray, isNull, max, min, type SQL } from "drizzle-orm";
import { cents, formatMoney } from "../../domain/money";
import { type Month, monthRange } from "../../domain/months";
import { sameName } from "../../domain/words";
import * as s from "../../db/schema";
import { among } from "../chunks";
import type { Db } from "../env";
import { type Found, together } from "../together";
import { created, deleted, type RowChange, updated } from "./changes";
import { conflict, invalid } from "./errors";
import { categoryInPlan, groupInPlan, newCategory, reorder, stamp } from "./lookups";
import { itemsFrom, itemsOnTransactionsRead, sharedCategoryChanges } from "./sharedItems";
import { newId, runWrite, type WriteContext } from "./write";

/** The next sort position, so a new group or category goes after the ones already there. */
async function nextSort(db: Db, table: typeof s.categoryGroups | typeof s.categories, where: SQL | undefined) {
  const [row] = await db
    .select({ last: max(table.sort) })
    .from(table)
    .where(where);
  // System groups sit at the far ends (lookups.ts), so they don't count.
  return Math.min((row?.last ?? -1) + 1, 999_999);
}

function requireName(name: string, what: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw invalid("name_required", `Give the ${what} a name.`);
  return trimmed;
}

/** The plan's groups, Allot's own included: they're in the same lists to choose from. */
const groupsNamed = (db: Db, planId: string) =>
  db
    .select({ id: s.categoryGroups.id, name: s.categoryGroups.name, hidden: s.categoryGroups.hidden })
    .from(s.categoryGroups)
    .where(and(eq(s.categoryGroups.planId, planId), isNull(s.categoryGroups.deletedAt)));

const categoriesNamed = (db: Db, groupId: string) =>
  db
    .select({ id: s.categories.id, name: s.categories.name, hidden: s.categories.hidden })
    .from(s.categories)
    .where(and(eq(s.categories.groupId, groupId), isNull(s.categories.deletedAt)));

interface Named {
  id: string;
  name: string;
  hidden: boolean;
}

/** Refuses a name another group has. `exceptId` is the one being renamed. */
function refuseTakenGroup(groups: Named[], name: string, exceptId?: string) {
  const taken = groups.find((g) => g.id !== exceptId && sameName(g.name, name));
  if (taken) throw conflict("group_exists", `There's already a ${called("group", taken)}. ${nextStep(taken)}`);
}

/** Refuses a name another category in the group has. `exceptId` is the one being renamed or moved. */
function refuseTakenCategory(categories: Named[], name: string, groupName: string, exceptId?: string) {
  const taken = categories.find((c) => c.id !== exceptId && sameName(c.name, name));
  if (taken)
    throw conflict(
      "category_exists",
      `There's already a ${called("category", taken)} in ${groupName}. ${nextStep(taken)}`,
    );
}

const called = (what: string, { name, hidden }: Named) => `${hidden ? "hidden " : ""}${what} called ${name}`;
const nextStep = ({ name, hidden }: Named) =>
  hidden ? `Show ${name} again, or choose another name.` : "Choose another name.";

export function createGroup(ctx: WriteContext, input: { name: string; sort?: number }) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const name = requireName(input.name, "group");
    refuseTakenGroup(await groupsNamed(db, plan.id), name);
    const sort =
      input.sort ??
      (await nextSort(
        db,
        s.categoryGroups,
        and(eq(s.categoryGroups.planId, plan.id), isNull(s.categoryGroups.system)),
      ));
    const group: s.CategoryGroup = {
      id: newId(now),
      planId: plan.id,
      name,
      sort,
      hidden: false,
      system: null,
      deletedAt: null,
      ...stamp(now),
    };
    return {
      value: group,
      changes: [created("category_groups", group)],
      action: "group.create",
      summary: `Added the ${group.name} group`,
    };
  });
}

export function updateGroup(
  ctx: WriteContext,
  groupId: string,
  input: { name?: string; sort?: number; hidden?: boolean },
) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const before = await groupInPlan(db, plan.id, groupId);
    const name = input.name === undefined ? before.name : requireName(input.name, "group");
    // One that shares its name already, such as from YNAB, can still change in other ways.
    if (name !== before.name) refuseTakenGroup(await groupsNamed(db, plan.id), name, before.id);
    const after: s.CategoryGroup = {
      ...before,
      name,
      sort: input.sort ?? before.sort,
      hidden: input.hidden ?? before.hidden,
      updatedAt: now,
    };
    return {
      value: after,
      changes: [updated("category_groups", before, after)],
      action: "group.update",
      summary: describe("group", before, after),
    };
  });
}

export function createCategory(ctx: WriteContext, input: { groupId: string; name: string; sort?: number }) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const group = await groupInPlan(db, plan.id, input.groupId);
    if (group.system) throw invalid("system_group", `Categories in ${group.name} are managed by Allot.`);
    const name = requireName(input.name, "category");
    refuseTakenCategory(await categoriesNamed(db, group.id), name, group.name);
    const sort = input.sort ?? (await nextSort(db, s.categories, eq(s.categories.groupId, group.id)));
    const category = newCategory({ planId: plan.id, groupId: group.id, name, sort }, now);
    return {
      value: category,
      changes: [created("categories", category)],
      action: "category.create",
      summary: `Added ${category.name} to ${group.name}`,
    };
  });
}

/**
 * Adds several groups with their categories in one change, after any already there: choosing them for a new plan.
 * One with an `id` is in the plan already: it gets the categories, and the name if that's changed.
 */
export function createCategories(
  ctx: WriteContext,
  input: { groups: { id?: string; name: string; categories: string[] }[] },
) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const firstSort = await nextSort(
      db,
      s.categoryGroups,
      and(eq(s.categoryGroups.planId, plan.id), isNull(s.categoryGroups.system)),
    );
    const changes: RowChange[] = [];
    // As they'll be named after this, so two groups can swap names.
    const named = (await groupsNamed(db, plan.id)).map((g) => {
      const wanted = input.groups.find((w) => w.id === g.id);
      return wanted ? { ...g, name: requireName(wanted.name, "group") } : g;
    });
    for (const [i, wanted] of input.groups.entries()) {
      const name = requireName(wanted.name, "group");
      const categories: Named[] = [];
      let groupId: string;
      let firstCategory = 0;
      if (wanted.id) {
        const before = await groupInPlan(db, plan.id, wanted.id);
        if (before.system) throw invalid("system_group", `Categories in ${before.name} are managed by Allot.`);
        if (before.name !== name) {
          refuseTakenGroup(named, name, before.id);
          changes.push(updated("category_groups", before, { ...before, name, updatedAt: now }));
        }
        groupId = before.id;
        categories.push(...(await categoriesNamed(db, groupId)));
        firstCategory = await nextSort(db, s.categories, eq(s.categories.groupId, groupId));
      } else {
        refuseTakenGroup(named, name);
        const group: s.CategoryGroup = {
          id: newId(now),
          planId: plan.id,
          name,
          sort: Math.min(firstSort + i, 999_999),
          hidden: false,
          system: null,
          deletedAt: null,
          ...stamp(now),
        };
        changes.push(created("category_groups", group));
        named.push(group);
        groupId = group.id;
      }
      wanted.categories.forEach((wantedName, index) => {
        const categoryName = requireName(wantedName, "category");
        refuseTakenCategory(categories, categoryName, name);
        const sort = Math.min(firstCategory + index, 999_999);
        const category = newCategory({ planId: plan.id, groupId, name: categoryName, sort }, now);
        categories.push(category);
        changes.push(created("categories", category));
      });
    }
    const count = input.groups.reduce((n, g) => n + g.categories.length, 0);
    return {
      value: { categories: count },
      changes,
      action: "category.create_many",
      summary: `Added ${count === 1 ? "1 category" : `${count} categories`}`,
    };
  });
}

export function updateCategory(
  ctx: WriteContext,
  categoryId: string,
  input: { name?: string; groupId?: string; sort?: number; hidden?: boolean; monthlyTarget?: number | null },
) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const before = await categoryInPlan(db, plan.id, categoryId);
    let newGroup: s.CategoryGroup | null = null;
    if (input.groupId !== undefined && input.groupId !== before.groupId) {
      if (before.role !== "spending")
        throw invalid("system_category", `${before.name} is managed by Allot and stays in its group.`);
      newGroup = await groupInPlan(db, plan.id, input.groupId);
      if (newGroup.system) throw invalid("system_group", `Categories in ${newGroup.name} are managed by Allot.`);
    }
    const name = input.name === undefined ? before.name : requireName(input.name, "category");
    // One that shares its name already, such as from YNAB, can still change in other ways.
    if (newGroup || name !== before.name) {
      const group = newGroup ?? (await groupInPlan(db, plan.id, before.groupId));
      refuseTakenCategory(await categoriesNamed(db, group.id), name, group.name, before.id);
    }
    const after: s.Category = {
      ...before,
      name,
      groupId: newGroup?.id ?? before.groupId,
      // A category moved to another group goes to the end of the group.
      sort:
        input.sort ??
        (newGroup
          ? await nextSort(db, s.categories, and(eq(s.categories.groupId, newGroup.id), isNull(s.categories.deletedAt)))
          : before.sort),
      hidden: input.hidden ?? before.hidden,
      monthlyTarget: input.monthlyTarget === undefined ? before.monthlyTarget : input.monthlyTarget,
      updatedAt: now,
    };
    return {
      value: after,
      changes: [updated("categories", before, after)],
      action: "category.update",
      summary: describeCategory(before, after, newGroup?.name ?? null, plan.currency),
    };
  });
}

/** "Renamed Food to Groceries and set a $500.00 monthly target for Groceries". */
function describeCategory(before: s.Category, after: s.Category, groupName: string | null, currency: string) {
  const parts: string[] = [];
  if (after.name !== before.name) parts.push(`renamed ${before.name} to ${after.name}`);
  if (groupName) parts.push(`moved ${after.name} to ${groupName}`);
  if (after.monthlyTarget !== before.monthlyTarget) {
    if (after.monthlyTarget === null) parts.push(`removed the monthly target for ${after.name}`);
    else if (before.monthlyTarget === null)
      parts.push(`set a ${formatMoney(cents(after.monthlyTarget), currency)} monthly target for ${after.name}`);
    else
      parts.push(
        `changed the monthly target for ${after.name} to ${formatMoney(cents(after.monthlyTarget), currency)}`,
      );
  }
  if (after.hidden !== before.hidden) parts.push(`${after.hidden ? "hid" : "showed"} ${after.name}`);
  if (parts.length === 0) return `Changed the ${after.name} category`;
  const sentence = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${sentence?.charAt(0).toUpperCase()}${sentence?.slice(1)}`;
}

function describe(
  what: "group" | "category",
  before: { name: string; hidden: boolean },
  after: { name: string; hidden: boolean },
) {
  if (after.name !== before.name) return `Renamed ${before.name} to ${after.name}`;
  if (after.hidden !== before.hidden) return `${after.hidden ? "Hid" : "Showed"} ${after.name}`;
  return `Changed the ${after.name} ${what}`;
}

/** At most this many lines move in one delete, so the write stays one reasonable batch. */
export const MOVE_LINES_LIMIT = 2000;

/**
 * A category's assignments in these months. With each month named, SQLite goes straight to the category's rows:
 * the key is by month, then category. Without them, it reads every category's.
 */
const assignmentsIn = (db: Db, planId: string, categoryId: string, months: readonly Month[]) =>
  db
    .select()
    .from(s.assignments)
    .where(
      and(
        eq(s.assignments.planId, planId),
        among(s.assignments.month, months),
        eq(s.assignments.categoryId, categoryId),
      ),
    );

/**
 * Deletes a category (product plan §5.1). If it has any history (spending or money assigned), the
 * history moves to `moveTo` first: its lines change category and its assigned amounts are added to
 * that category's, month by month. Its scheduled transactions, its shared category matches and the
 * shared categories of its shared lines follow. Merging two categories (`merge`) is the same thing
 * under another name in Activity. Undo puts it all back.
 */
export function deleteCategory(
  ctx: WriteContext,
  categoryId: string,
  input: { moveTo?: string | null; merge?: boolean },
) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const category = await categoryInPlan(db, plan.id, categoryId);
    if (category.role !== "spending")
      throw invalid("system_category", `${category.name} is managed by Allot, so it can't be deleted.`);

    const [lines, [first], [last]] = await db.batch([
      db
        .select()
        .from(s.transactionLines)
        .where(and(eq(s.transactionLines.planId, plan.id), eq(s.transactionLines.categoryId, category.id))),
      // The plan's first and last months with money assigned. Asked for apart, SQLite takes each from an end of the key.
      db
        .select({ month: min(s.assignments.month) })
        .from(s.assignments)
        .where(eq(s.assignments.planId, plan.id)),
      db
        .select({ month: max(s.assignments.month) })
        .from(s.assignments)
        .where(eq(s.assignments.planId, plan.id)),
    ]);
    const months = first?.month && last?.month ? monthRange(first.month, last.month) : [];
    const assigned = await assignmentsIn(db, plan.id, category.id, months);
    const hasHistory = lines.length > 0 || assigned.length > 0;

    const changes: RowChange[] = [];
    let target: s.Category | null = null;
    if (input.moveTo) {
      if (input.moveTo === category.id) throw invalid("same_category", "Choose a different category to move them to.");
      target = await categoryInPlan(db, plan.id, input.moveTo);
      if (target.role !== "spending")
        throw invalid("system_category", `${target.name} is managed by Allot. Choose another category.`);
    } else if (hasHistory) {
      throw invalid(
        "history_needs_a_home",
        `${category.name} has transactions or money assigned. Choose a category to move them to.`,
      );
    } else if (input.merge) {
      throw invalid("merge_needs_a_category", `Choose a category to merge ${category.name} into.`);
    }
    if (target && hasHistory) {
      const into = target;
      if (lines.length > MOVE_LINES_LIMIT) {
        throw invalid(
          "too_much_history",
          `${category.name} has ${lines.length} transactions, more than Allot can move at once (${MOVE_LINES_LIMIT}).`,
        );
      }

      for (const line of lines)
        changes.push(updated("transaction_lines", line, { ...line, categoryId: into.id, updatedAt: now }));

      // Assigned amounts add to the other category's in the same month.
      const theirs = await assignmentsIn(
        db,
        plan.id,
        into.id,
        assigned.map((a) => a.month),
      );
      const existing = new Map(theirs.map((a) => [a.month, a]));
      const added: RowChange[] = [];
      const summed: RowChange[] = [];
      const cancelled: RowChange[] = [];
      for (const row of assigned) {
        const other = existing.get(row.month);
        if (!other) added.push(created("assignments", { ...row, categoryId: into.id, ...stamp(now) }));
        else if (other.amount + row.amount === 0) cancelled.push(deleted("assignments", other));
        else
          summed.push(updated("assignments", other, { ...other, amount: other.amount + row.amount, updatedAt: now }));
      }
      // Each kind together, so they're written together (`statementsFor`).
      changes.push(...assigned.map((row) => deleted("assignments", row)), ...cancelled, ...added, ...summed);
    }

    // What's still to come goes to the new category too, even with no history; without one it's entered needing a category.
    const scheduled = await db
      .select()
      .from(s.scheduledTransactionLines)
      .where(
        and(eq(s.scheduledTransactionLines.planId, plan.id), eq(s.scheduledTransactionLines.categoryId, category.id)),
      );
    for (const line of scheduled)
      changes.push(
        updated("scheduled_transaction_lines", line, { ...line, categoryId: target?.id ?? null, updatedAt: now }),
      );

    if (target) changes.push(...(await followingChanges(db, plan.id, category.id, target.id, lines, now)));

    changes.push(updated("categories", category, { ...category, deletedAt: now, updatedAt: now }));
    const count = lines.length === 1 ? "1 transaction" : `${lines.length} transactions`;
    const moved = [...(lines.length > 0 ? [count] : []), ...(assigned.length > 0 ? ["its assigned money"] : [])].join(
      " and ",
    );
    return {
      value: { id: category.id, movedTo: target?.id ?? null },
      changes,
      action: "category.delete",
      summary:
        !target || (!input.merge && !hasHistory)
          ? `Deleted ${category.name}`
          : input.merge
            ? `Merged ${category.name} into ${target.name}`
            : `Deleted ${category.name} and moved ${moved} to ${target.name}`,
    };
  });
}

/**
 * What goes with a category to the one that takes its place: its shared category matches, which send future
 * transactions and settlements there, and the shared categories of the items on its lines.
 */
async function followingChanges(
  db: Db,
  planId: string,
  fromId: string,
  toId: string,
  lines: readonly s.TransactionLine[],
  now: number,
): Promise<RowChange[]> {
  const m = s.sharedCategoryMappings;
  const { matches, shared } = await together(db, {
    matches: db
      .select()
      .from(m)
      .where(and(eq(m.planId, planId), inArray(m.categoryId, [fromId, toId]))),
    shared: itemsOnTransactionsRead(
      db,
      and(eq(s.transactionLines.planId, planId), eq(s.transactionLines.categoryId, fromId))!,
    ),
  });
  // A category counts in one shared category, so one that already does stays where it is.
  const counts = matches.some((x) => x.kind === "import" && x.categoryId === toId);
  const moved = matches.filter((x) => x.categoryId === fromId && !(x.kind === "import" && counts));
  const arriving = moved.map((x) => ({ ...x, categoryId: toId, updatedAt: now }));
  // The old category's match, which its items may have, and the one the new category has after this.
  const imports = new Map(
    [...matches, ...arriving].filter((x) => x.kind === "import").map((x) => [x.categoryId, x.sharedCategoryId]),
  );
  const items = sharedCategoryChanges(
    itemsFrom(shared),
    lines.map((before) => ({ before, after: { ...before, categoryId: toId } })),
    imports,
    now,
  );
  return [
    ...items,
    // The category is part of a match's key. The old ones go first: a shared category has one place for settlements.
    ...moved.map((x) => deleted("shared_category_mappings", x)),
    ...arriving.map((x) => created("shared_category_mappings", x)),
  ];
}

/** Finds whether a group has categories in use, for `refuseDeletingGroup`. Null without a group. */
export const deletingGroupReads = (db: Db, groupId: string | undefined) => ({
  categoriesLeft: groupId
    ? db
        .select({ id: s.categories.id })
        .from(s.categories)
        .where(and(eq(s.categories.groupId, groupId), isNull(s.categories.deletedAt)))
        .limit(1)
    : null,
});

/** Refuses to delete a group with categories in use, given what `deletingGroupReads` found. */
export function refuseDeletingGroup(
  { name }: Pick<s.CategoryGroup, "name">,
  { categoriesLeft }: Found<ReturnType<typeof deletingGroupReads>>,
) {
  if (categoriesLeft.length > 0)
    throw invalid("group_not_empty", `${name} still has categories. Delete or move them first.`);
}

/** Deletes a group with no categories left in it. */
export function deleteGroup(ctx: WriteContext, groupId: string) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const group = await groupInPlan(db, plan.id, groupId);
    if (group.system) throw invalid("system_group", `${group.name} is managed by Allot, so it can't be deleted.`);
    refuseDeletingGroup(group, await together(db, deletingGroupReads(db, group.id)));
    // Deleted categories still point at the group (for undo), so then the group is marked deleted instead.
    const anyCategories = await db
      .select({ id: s.categories.id })
      .from(s.categories)
      .where(eq(s.categories.groupId, group.id))
      .limit(1);
    const change =
      anyCategories.length > 0
        ? updated("category_groups", group, { ...group, deletedAt: now, updatedAt: now })
        : deleted("category_groups", group);
    return {
      value: { id: group.id },
      changes: [change],
      action: "group.delete",
      summary: `Deleted the ${group.name} group`,
    };
  });
}

/** Puts the plan's own groups in the given order. */
export function orderGroups(ctx: WriteContext, groupIds: string[]) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const groups = await db
      .select()
      .from(s.categoryGroups)
      .where(
        and(eq(s.categoryGroups.planId, plan.id), isNull(s.categoryGroups.system), isNull(s.categoryGroups.deletedAt)),
      );
    const changes = reorder(groups, groupIds, now).map(([before, after]) => updated("category_groups", before, after));
    return { value: { groupIds }, changes, action: "group.order", summary: "Reordered the groups" };
  });
}

/** Puts a group's categories in the given order. */
export function orderCategories(ctx: WriteContext, groupId: string, categoryIds: string[]) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const group = await groupInPlan(db, plan.id, groupId);
    const categories = await db
      .select()
      .from(s.categories)
      .where(and(eq(s.categories.groupId, group.id), isNull(s.categories.deletedAt)));
    const changes = reorder(categories, categoryIds, now).map(([before, after]) =>
      updated("categories", before, after),
    );
    return {
      value: { categoryIds },
      changes,
      action: "category.order",
      summary: `Reordered the categories in ${group.name}`,
    };
  });
}
