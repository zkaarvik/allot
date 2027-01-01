/**
 * The Settle up screen's writes (product plan §6.2–6.3): adding items to a tab ("Add all" to the
 * default one), moving them between open tabs, taking them off, and tabs themselves.
 *
 * Shared items belong to the pair, not to one plan, so these go through the acting plan's `runWrite`
 * and may change items either plan paid. No money moves, but every change is logged and undoable.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { DEFAULT_TAB_NAME } from "../../domain/tabs";
import * as s from "../../db/schema";
import { plural, sameName } from "../../domain/words";
import type { Db } from "../env";
import { created, deleted, type RowChange, updated } from "./changes";
import { conflict, invalid, notFound } from "./errors";
import { stamp } from "./lookups";
import { onTab } from "./settlements";
import { requirePair, stateOf } from "./sharedItems";
import { newId, runWrite, type WriteContext } from "./write";

async function openTab(db: Db, pair: s.SharingPair, tabId: string): Promise<s.Tab> {
  const tab = await db.query.tabs.findFirst({ where: and(eq(s.tabs.id, tabId), eq(s.tabs.sharingPairId, pair.id)) });
  if (!tab) throw notFound("tab_not_found", "This tab doesn't exist.");
  if (tab.status !== "open") throw conflict("tab_closed", `${tab.name} is settled, so nothing can be added to it.`);
  return tab;
}

/** The pair's open tabs: a new or renamed one can't have the name of any of them. A settled tab's name is free. */
const openTabs = (db: Db, pair: s.SharingPair) =>
  db
    .select()
    .from(s.tabs)
    .where(and(eq(s.tabs.sharingPairId, pair.id), eq(s.tabs.status, "open")));

function refuseTakenName(open: readonly s.Tab[], name: string, exceptId?: string) {
  const taken = open.find((t) => t.id !== exceptId && sameName(t.name, name));
  if (taken) throw conflict("tab_exists", `There's already a tab called ${taken.name}. Choose another name.`);
}

/** The pair's open default tab, or a new one, called `name`, when the last was settled. */
async function defaultTab(
  db: Db,
  pair: s.SharingPair,
  now: number,
  name: string,
): Promise<{ tab: s.Tab; changes: RowChange[] }> {
  const open = await openTabs(db, pair);
  const tab = open.find((t) => t.isDefault);
  if (tab) return { tab, changes: [] };
  refuseTakenName(open, name);
  const made: s.Tab = {
    id: newId(now),
    sharingPairId: pair.id,
    name,
    isDefault: true,
    status: "open",
    closedAt: null,
    closedBy: null,
    ...stamp(now),
  };
  return { tab: made, changes: [created("tabs", made)] };
}

async function itemsWithState(db: Db, pair: s.SharingPair, itemIds: readonly string[]) {
  if (itemIds.length === 0) return [];
  const rows = await db
    .select({ item: s.sharedItems, tabStatus: s.tabs.status })
    .from(s.sharedItems)
    .leftJoin(s.tabs, eq(s.tabs.id, s.sharedItems.tabId))
    .where(and(inArray(s.sharedItems.id, [...new Set(itemIds)]), eq(s.sharedItems.sharingPairId, pair.id)));
  if (rows.length !== new Set(itemIds).size)
    throw notFound("shared_item_not_found", "One of these items isn't shared with this plan.");
  return rows.map((r) => ({ item: r.item, state: stateOf(r.tabStatus) }));
}

function moveChanges(
  rows: { item: s.SharedItem; state: ReturnType<typeof stateOf> }[],
  tabId: string | null,
  now: number,
): RowChange[] {
  const changes: RowChange[] = [];
  for (const { item, state } of rows) {
    if (state === "settled")
      throw conflict(
        "shared_settled",
        `${item.description || "An item"} is already settled. Undo the settlement to move it.`,
      );
    if (tabId !== null && item.sharedCategoryId === null) {
      throw invalid(
        "shared_category_required",
        `Choose a shared category for ${item.description || "the item"} before adding it to a tab.`,
      );
    }
    if (item.tabId !== tabId) changes.push(updated("shared_items", item, { ...item, tabId, updatedAt: now }));
  }
  return changes;
}

/** Adds items to an open tab, moves them to another, or takes them off (`tabId` null: back to To share). */
export function moveItems(ctx: WriteContext, input: { itemIds: string[]; tabId: string | null }) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const pair = await requirePair(db, plan);
    const tab = input.tabId ? await openTab(db, pair, input.tabId) : null;
    const rows = await itemsWithState(db, pair, input.itemIds);
    const changes = moveChanges(rows, tab?.id ?? null, now);
    const n = plural(changes.length, "item", "items");
    const wasOn = rows.some((r) => r.item.tabId !== null);
    return {
      value: { moved: changes.length },
      changes,
      action: "shared.move",
      summary: tab
        ? wasOn
          ? `Moved ${n} to the ${tab.name} tab`
          : `Added ${n} to the ${tab.name} tab`
        : `Took ${n} off the tab`,
    };
  });
}

/** "Add all": every To share item with a shared category goes on the default tab. Items still needing one stay. `name` is for the tab this opens when there isn't one. */
export function addAllToDefault(ctx: WriteContext, name = DEFAULT_TAB_NAME) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const pair = await requirePair(db, plan);
    const waiting = await db
      .select()
      .from(s.sharedItems)
      .where(and(eq(s.sharedItems.sharingPairId, pair.id), isNull(s.sharedItems.tabId)));
    const ready = waiting.filter((i) => i.sharedCategoryId !== null);
    if (ready.length === 0) {
      throw invalid(
        "nothing_to_add",
        waiting.length === 0 ? "There's nothing to add to a tab." : "Choose a shared category for each item first.",
      );
    }
    const { tab, changes } = await defaultTab(db, pair, now, name);
    for (const item of ready) changes.push(updated("shared_items", item, { ...item, tabId: tab.id, updatedAt: now }));
    const left = waiting.length - ready.length;
    return {
      value: { added: ready.length, needCategory: left, tabId: tab.id },
      changes,
      action: "shared.add_all",
      summary: `Added ${plural(ready.length, "item", "items")} to the ${tab.name} tab${left > 0 ? `; ${plural(left, "item needs", "items need")} a shared category` : ""}`,
    };
  });
}

/** A new open tab, such as "Japan trip". */
export function createTab(ctx: WriteContext, name: string) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const pair = await requirePair(db, plan);
    const trimmed = name.trim();
    refuseTakenName(await openTabs(db, pair), trimmed);
    const tab: s.Tab = {
      id: newId(now),
      sharingPairId: pair.id,
      name: trimmed,
      isDefault: false,
      status: "open",
      closedAt: null,
      closedBy: null,
      ...stamp(now),
    };
    return { value: tab, changes: [created("tabs", tab)], action: "tab.create", summary: `Opened the tab ${tab.name}` };
  });
}

/** Renames an open tab, or removes one that's empty (not the default tab). */
export function updateTab(
  ctx: WriteContext,
  tabId: string,
  input: { name?: string | undefined; remove?: boolean | undefined },
) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const pair = await requirePair(db, plan);
    const tab = await openTab(db, pair, tabId);
    if (input.remove) {
      if (tab.isDefault) throw invalid("default_tab", `${tab.name} is the default tab, so it stays.`);
      const onIt = await db.select({ id: s.sharedItems.id }).from(s.sharedItems).where(onTab(pair, tab.id)).limit(1);
      if (onIt.length > 0)
        throw conflict(
          "tab_not_empty",
          `${tab.name} has items on it. Move them to another tab or take them off first.`,
        );
      return {
        value: null,
        changes: [deleted("tabs", tab)],
        action: "tab.remove",
        summary: `Removed the tab ${tab.name}`,
      };
    }
    const name = input.name?.trim() || tab.name;
    if (name !== tab.name) refuseTakenName(await openTabs(db, pair), name, tab.id);
    return {
      value: { ...tab, name },
      changes: name === tab.name ? [] : [updated("tabs", tab, { ...tab, name, updatedAt: now })],
      action: "tab.rename",
      summary: `Renamed the tab ${tab.name} to ${name}`,
    };
  });
}
