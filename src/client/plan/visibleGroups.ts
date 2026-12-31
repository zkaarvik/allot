/** Which groups and categories the plan shows, and which it leaves out as hidden. */
import type { MonthCategory } from "../lib/plan";

/** What a group and its categories are called. A month's figures are left out while they load. */
export interface NamedGroup {
  id: string;
  name: string;
  hidden: boolean;
  categories: (Pick<MonthCategory, "id" | "name" | "hidden" | "role"> &
    Partial<Pick<MonthCategory, "owed" | "available">>)[];
}

/**
 * Hidden ones show while they're overspent or have shared spending to settle: a shortfall that isn't covered comes out
 * of next month's "Waiting for a job", and what's owed is never out of sight.
 */
export const categoryShown = (group: NamedGroup, c: NamedGroup["categories"][number]) =>
  (!group.hidden && !c.hidden) || Boolean(c.owed) || (c.available ?? 0) < 0;

/** The groups and categories that aren't hidden, and hidden ones that need something done. */
export const visibleGroups = <G extends NamedGroup>(groups: G[]) =>
  groups
    .map((g): G => ({ ...g, categories: g.categories.filter((c) => categoryShown(g, c)) }))
    .filter((g) => !g.hidden || g.categories.length > 0);

/** How many categories `visibleGroups` leaves out. A hidden group without categories counts as one. */
export const countHidden = (groups: NamedGroup[]) =>
  groups.reduce(
    (n, g) => n + (g.hidden && g.categories.length === 0 ? 1 : g.categories.filter((c) => !categoryShown(g, c)).length),
    0,
  );
