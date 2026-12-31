/**
 * Writes that manage a plan: accounts, groups and categories, targets, notes, and assigning several
 * categories at once (product plan §5.1). Each shows its summary with Undo.
 */
import type { InferRequestType } from "hono/client";
import type { Cents } from "../../domain/money";
import type { Month } from "../../domain/months";
import { call } from "./api";
import { keyHeader, planApi, usePlanWrite } from "./plan";

export type NewAccount = InferRequestType<typeof planApi.accounts.$post>["json"];
type AccountChange = InferRequestType<(typeof planApi.accounts)[":accountId"]["$patch"]>["json"];
type GroupChange = InferRequestType<(typeof planApi.groups)[":groupId"]["$patch"]>["json"];
export type CategoryChange = InferRequestType<(typeof planApi.categories)[":categoryId"]["$patch"]>["json"];

/** Writes whose problems belong in the toast: menu actions with no form to show them in. */
const fromMenu = { toastErrors: true };

export function useAccountWrites(planId: string) {
  return {
    create: usePlanWrite(planId, (json: NewAccount, key) =>
      call(planApi.accounts.$post({ param: { planId }, json }, keyHeader(key))),
    ),
    update: usePlanWrite(
      planId,
      ({ accountId, ...json }: AccountChange & { accountId: string }, key) =>
        call(planApi.accounts[":accountId"].$patch({ param: { planId, accountId }, json }, keyHeader(key))),
      fromMenu,
    ),
    rename: usePlanWrite(planId, ({ accountId, name }: { accountId: string; name: string }, key) =>
      call(planApi.accounts[":accountId"].$patch({ param: { planId, accountId }, json: { name } }, keyHeader(key))),
    ),
    order: usePlanWrite(
      planId,
      (accountIds: string[], key) =>
        call(planApi["account-order"].$put({ param: { planId }, json: { accountIds } }, keyHeader(key))),
      fromMenu,
    ),
  };
}

export function useCategoryWrites(planId: string) {
  return {
    /** Several groups with their categories at once, for a new plan. Its dialogs show their own problems. */
    addMany: usePlanWrite(planId, (groups: { id?: string; name: string; categories: string[] }[], key) =>
      call(planApi["category-groups"].$post({ param: { planId }, json: { groups } }, keyHeader(key))),
    ),
    updateGroup: usePlanWrite(
      planId,
      ({ groupId, ...json }: GroupChange & { groupId: string }, key) =>
        call(planApi.groups[":groupId"].$patch({ param: { planId, groupId }, json }, keyHeader(key))),
      fromMenu,
    ),
    renameGroup: usePlanWrite(planId, ({ groupId, name }: { groupId: string; name: string }, key) =>
      call(planApi.groups[":groupId"].$patch({ param: { planId, groupId }, json: { name } }, keyHeader(key))),
    ),
    deleteGroup: usePlanWrite(
      planId,
      (groupId: string, key) =>
        call(planApi.groups[":groupId"].$delete({ param: { planId, groupId } }, keyHeader(key))),
      fromMenu,
    ),
    orderGroups: usePlanWrite(
      planId,
      (groupIds: string[], key) =>
        call(planApi["group-order"].$put({ param: { planId }, json: { groupIds } }, keyHeader(key))),
      fromMenu,
    ),
    orderCategories: usePlanWrite(
      planId,
      ({ groupId, categoryIds }: { groupId: string; categoryIds: string[] }, key) =>
        call(
          planApi.groups[":groupId"].order.$put({ param: { planId, groupId }, json: { categoryIds } }, keyHeader(key)),
        ),
      fromMenu,
    ),
    /** From the menu: hiding, showing and the like. */
    updateCategory: usePlanWrite(
      planId,
      ({ categoryId, ...json }: CategoryChange & { categoryId: string }, key) =>
        call(planApi.categories[":categoryId"].$patch({ param: { planId, categoryId }, json }, keyHeader(key))),
      fromMenu,
    ),
    /** From the dialog, which shows its own problems. */
    changeCategory: usePlanWrite(planId, ({ categoryId, ...json }: CategoryChange & { categoryId: string }, key) =>
      call(planApi.categories[":categoryId"].$patch({ param: { planId, categoryId }, json }, keyHeader(key))),
    ),
    deleteCategory: usePlanWrite(
      planId,
      ({ categoryId, moveTo, merge }: { categoryId: string; moveTo?: string; merge?: boolean }, key) =>
        call(
          planApi.categories[":categoryId"].$delete(
            {
              param: { planId, categoryId },
              query: { ...(moveTo && { moveTo }), ...(merge && { merge: "true" as const }) },
            },
            keyHeader(key),
          ),
        ),
    ),
  };
}

export function useAssignMany(planId: string, month: Month) {
  return usePlanWrite(
    planId,
    ({ amounts, reason }: { amounts: { categoryId: string; amount: Cents }[]; reason?: "targets" }, key) =>
      call(
        planApi.months[":month"].assigned.$post(
          { param: { planId, month }, json: { amounts, reason } },
          keyHeader(key),
        ),
      ),
    fromMenu,
  );
}

/** Moves money between two categories, one move after another, each its own change with its own summary. */
export function useMoves(planId: string, month: Month) {
  return usePlanWrite(
    planId,
    (json: { fromCategoryId: string; toCategoryId: string; amount: Cents }, key) =>
      call(planApi.months[":month"].moves.$post({ param: { planId, month }, json }, keyHeader(key))),
    fromMenu,
  );
}

export function useMonthNotes(planId: string, month: Month) {
  return usePlanWrite(
    planId,
    (notes: string, key) =>
      call(
        planApi.months[":month"].notes.$put(
          { param: { planId, month }, json: { notes } },
          // Sent even if the page is being left.
          { ...keyHeader(key), init: { keepalive: true } },
        ),
      ),
    fromMenu,
  );
}
