/** Groups and categories being named for a new plan, before they're added. */
import { sameName } from "../../domain/words";

export interface OwnGroup {
  /** Set for a group that's in the plan already, with nothing in it yet. */
  id?: string;
  name: string;
  /** Always ends in a blank one, where the next is typed, unless the group is full. */
  categories: string[];
}

/** The most that can be added at once (`POST category-groups`). */
export const MAX_GROUPS = 20;
export const MAX_CATEGORIES = 50;

export const NEW_GROUP: OwnGroup = { name: "", categories: [""] };

export const withBlank = (categories: string[]) =>
  categories.at(-1)?.trim() === "" || categories.length >= MAX_CATEGORIES ? categories : [...categories, ""];

/** What to start from: the plan's empty groups, or a blank one. */
export const startingGroups = (inPlan: { id: string; name: string }[]): OwnGroup[] =>
  inPlan.length > 0 ? inPlan.slice(0, MAX_GROUPS).map(({ id, name }) => ({ id, name, categories: [""] })) : [NEW_GROUP];

/** What to add: each group with its named categories, leaving out groups with none. */
export const namedGroups = (groups: OwnGroup[]) =>
  groups
    .map((g) => ({
      ...(g.id && { id: g.id }),
      name: g.name.trim(),
      categories: g.categories.map((c) => c.trim()).filter(Boolean),
    }))
    .filter((g) => g.categories.length > 0);

/** The first name that's there already: a group's, or with `index` a category's in its group. Blank ones don't count. */
export function repeatedName(groups: OwnGroup[]): { at: number; index?: number; name: string } | null {
  const repeated = (names: string[]) =>
    names.findIndex((name, i) => name !== "" && names.slice(0, i).some((earlier) => sameName(earlier, name)));
  const names = groups.map((g) => g.name.trim());
  const at = repeated(names);
  if (at >= 0) return { at, name: names[at]! };
  for (const [group, { categories }] of groups.entries()) {
    const trimmed = categories.map((c) => c.trim());
    const index = repeated(trimmed);
    if (index >= 0) return { at: group, index, name: trimmed[index]! };
  }
  return null;
}
