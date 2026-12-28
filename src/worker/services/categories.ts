/** Category groups and categories. Payment and income categories are managed by the app. */
import { and, eq, inArray, isNull, max, type SQL } from "drizzle-orm";
import { cents, formatMoney } from "../../domain/money";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { created, deleted, type RowChange, updated } from "./changes";
import { invalid } from "./errors";
import { categoryInPlan, groupInPlan, newCategory, reorder, stamp } from "./lookups";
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

export function createGroup(ctx: WriteContext, input: { name: string; sort?: number }) {
  return runWrite(ctx, async ({ db, plan, now }) => {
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
      name: requireName(input.name, "group"),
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
    const after: s.CategoryGroup = {
      ...before,
      name: input.name === undefined ? before.name : requireName(input.name, "group"),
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
    const sort = input.sort ?? (await nextSort(db, s.categories, eq(s.categories.groupId, group.id)));
    const category = newCategory(
      { planId: plan.id, groupId: group.id, name: requireName(input.name, "category"), sort },
      now,
    );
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
    for (const [i, wanted] of input.groups.entries()) {
      const name = requireName(wanted.name, "group");
      let groupId: string;
      let firstCategory = 0;
      if (wanted.id) {
        const before = await groupInPlan(db, plan.id, wanted.id);
        if (before.system) throw invalid("system_group", `Categories in ${before.name} are managed by Allot.`);
        if (before.name !== name) changes.push(updated("category_groups", before, { ...before, name, updatedAt: now }));
        groupId = before.id;
        firstCategory = await nextSort(db, s.categories, eq(s.categories.groupId, groupId));
      } else {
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
        groupId = group.id;
      }
      wanted.categories.forEach((category, index) => {
        const sort = Math.min(firstCategory + index, 999_999);
        changes.push(
          created(
            "categories",
            newCategory({ planId: plan.id, groupId, name: requireName(category, "category"), sort }, now),
          ),
        );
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
    const after: s.Category = {
      ...before,
      name: input.name === undefined ? before.name : requireName(input.name, "category"),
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
 * Deletes a category (product plan §5.1). If it has any history (spending or money assigned), the
 * history moves to `moveTo` first: its lines change category and its assigned amounts are added to
 * that category's, month by month. Its scheduled transactions and shared category matches
 * follow. Merging two categories (`merge`) is the same thing under another name
 * in Activity. Undo puts it all back.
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

    const lines = await db
      .select()
      .from(s.transactionLines)
      .where(and(eq(s.transactionLines.planId, plan.id), eq(s.transactionLines.categoryId, category.id)));
    const assigned = await db
      .select()
      .from(s.assignments)
      .where(and(eq(s.assignments.planId, plan.id), eq(s.assignments.categoryId, category.id)));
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
      const theirs = await db
        .select()
        .from(s.assignments)
        .where(and(eq(s.assignments.planId, plan.id), eq(s.assignments.categoryId, into.id)));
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

    if (target) changes.push(...(await followingChanges(db, plan.id, category.id, target.id, now)));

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

/** What sends future transactions and settlements to a category, sent to the one that takes its place: its shared category matches. */
async function followingChanges(
  db: Db,
  planId: string,
  fromId: string,
  toId: string,
  now: number,
): Promise<RowChange[]> {
  const m = s.sharedCategoryMappings;
  const matches = await db
    .select()
    .from(m)
    .where(and(eq(m.planId, planId), inArray(m.categoryId, [fromId, toId])));
  // A category counts in one shared category, so one that already does stays where it is.
  const counts = matches.some((x) => x.kind === "import" && x.categoryId === toId);
  const moved = matches.filter((x) => x.categoryId === fromId && !(x.kind === "import" && counts));
  return [
    // The category is part of a match's key. The old ones go first: a shared category has one place for settlements.
    ...moved.map((x) => deleted("shared_category_mappings", x)),
    ...moved.map((x) => created("shared_category_mappings", { ...x, categoryId: toId, updatedAt: now })),
  ];
}

/** Deletes a group with no categories left in it. */
export function deleteGroup(ctx: WriteContext, groupId: string) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const group = await groupInPlan(db, plan.id, groupId);
    if (group.system) throw invalid("system_group", `${group.name} is managed by Allot, so it can't be deleted.`);
    const live = await db
      .select({ id: s.categories.id })
      .from(s.categories)
      .where(and(eq(s.categories.groupId, group.id), isNull(s.categories.deletedAt)))
      .limit(1);
    if (live.length > 0)
      throw invalid("group_not_empty", `${group.name} still has categories. Delete or move them first.`);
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
