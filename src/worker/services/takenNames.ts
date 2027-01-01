/**
 * Undo and redo put rows back as they were, names included, and something else may have taken a name since. So they
 * check the names they bring back, as adding and renaming do (technical design §8), and that a category they bring
 * back has its group.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { sameName } from "../../domain/words";
import * as s from "../../db/schema";
import { among } from "../chunks";
import type { Db } from "../env";
import type { Found } from "../together";
import type { RowChange } from "./changes";
import { conflict } from "./errors";

/** Something in use, by the name it's known by. */
interface Named {
  noun: "account" | "group" | "category" | "tab";
  id: string;
  name: string;
  /** Where no other of its kind can have the name: a plan, a category's group, or the pair whose tab it is. */
  within: string;
  /** What tells it apart in a message, such as "hidden". */
  described?: "closed" | "hidden" | "open" | undefined;
}

const account = (a: s.Account): Named => ({
  noun: "account",
  id: a.id,
  name: a.name,
  within: a.planId,
  described: a.closed ? "closed" : undefined,
});
const group = (g: s.CategoryGroup): Named | null =>
  g.deletedAt === null
    ? { noun: "group", id: g.id, name: g.name, within: g.planId, described: g.hidden ? "hidden" : undefined }
    : null;
const category = (c: s.Category): Named | null =>
  c.deletedAt === null
    ? { noun: "category", id: c.id, name: c.name, within: c.groupId, described: c.hidden ? "hidden" : undefined }
    : null;
/** A settled tab's name is free. */
const tab = (t: s.Tab): Named | null =>
  t.status === "open" ? { noun: "tab", id: t.id, name: t.name, within: t.sharingPairId, described: "open" } : null;

/** A changed row's name before or after. Null when it isn't in use then, and undefined for a table with no such names. */
function nameIn(change: RowChange, side: "before" | "after"): Named | null | undefined {
  switch (change.table) {
    case "accounts":
      return change[side] && account(change[side]);
    case "category_groups":
      return change[side] && group(change[side]);
    case "categories":
      return change[side] && category(change[side]);
    case "tabs":
      return change[side] && tab(change[side]);
    default:
      return undefined;
  }
}

/** Income's group and category, which Allot adds whatever else has their names. */
const addedByAllot = (change: RowChange) =>
  change.before === null &&
  ((change.table === "category_groups" && change.after?.system != null) ||
    (change.table === "categories" && change.after?.role === "income"));

/** The names a change set leaves its rows with, by row, and those of them that a row didn't have before. */
export function namesLeft(changes: readonly RowChange[]) {
  const before = new Map<string, Named | null>();
  const after = new Map<string, Named | null>();
  const exempt = new Set<string>();
  for (const change of changes) {
    const [was, is] = [nameIn(change, "before"), nameIn(change, "after")];
    if (was === undefined || is === undefined) continue;
    const { id } = (change.before ?? change.after) as { id: string };
    if (!before.has(id)) before.set(id, was);
    after.set(id, is);
    if (addedByAllot(change)) exempt.add(id);
  }
  const taking = [...after.values()].filter((is): is is Named => {
    if (!is || exempt.has(is.id)) return false;
    const was = before.get(is.id);
    return !was || was.name !== is.name || was.within !== is.within;
  });
  return { after, taking };
}

type NamesLeft = ReturnType<typeof namesLeft>;

/**
 * Finds what else could have the names being taken, for `refuseTakenNames`, and the groups, deleted ones included, for
 * `refuseDeletedGroups`. The plan's accounts are read already.
 */
export function takenNameReads(db: Db, planId: string, { taking }: NamesLeft) {
  const within = (noun: Named["noun"]) => [...new Set(taking.filter((n) => n.noun === noun).map((n) => n.within))];
  const [groupIds, pairIds] = [within("category"), within("tab")];
  return {
    namedGroups:
      groupIds.length > 0 || within("group").length > 0
        ? db.select().from(s.categoryGroups).where(eq(s.categoryGroups.planId, planId))
        : null,
    namedCategories:
      groupIds.length > 0
        ? db
            .select()
            .from(s.categories)
            .where(and(among(s.categories.groupId, groupIds), isNull(s.categories.deletedAt)))
        : null,
    namedTabs:
      pairIds.length > 0
        ? db
            .select()
            .from(s.tabs)
            .where(and(inArray(s.tabs.sharingPairId, pairIds), eq(s.tabs.status, "open")))
        : null,
  };
}

/**
 * Refuses to put a category in use in a group that's been deleted since, where the plan wouldn't show it. Deleting the
 * group didn't change the category's own row, so the check on `updated_at` misses it.
 */
export function refuseDeletedGroups(
  { after, taking }: NamesLeft,
  { namedGroups }: Pick<Found<ReturnType<typeof takenNameReads>>, "namedGroups">,
) {
  for (const { noun, within } of taking) {
    if (noun !== "category" || after.get(within)) continue;
    const gone = namedGroups.find((g) => g.id === within && g.deletedAt !== null);
    if (gone) throw conflict("group_deleted", `The ${gone.name} group was deleted. Undo deleting the group first.`);
  }
}

/** Refuses to bring back a name that something else has by now. `next` is what to do once it's free. */
export function refuseTakenNames(
  { after, taking }: NamesLeft,
  found: Found<ReturnType<typeof takenNameReads>> & { planAccounts: readonly s.Account[] },
  next: string,
) {
  if (taking.length === 0) return;
  const others = [
    ...found.planAccounts.map(account),
    ...found.namedGroups.map(group),
    ...found.namedCategories.map(category),
    ...found.namedTabs.map(tab),
  ].filter((n) => n !== null && !after.has(n.id));
  const all = [...others, ...after.values()].filter((n) => n !== null);
  for (const { noun, id, name, within } of taking) {
    const taken = all.find((n) => n.noun === noun && n.id !== id && n.within === within && sameName(n.name, name));
    if (!taken) continue;
    const place = noun === "category" && all.find((n) => n.noun === "group" && n.id === within);
    throw conflict(
      `${noun}_exists`,
      `Another ${taken.described ? `${taken.described} ` : ""}${noun}${place ? ` in ${place.name}` : ""} is called ${taken.name}. Rename that ${noun}, then ${next}.`,
    );
  }
}
