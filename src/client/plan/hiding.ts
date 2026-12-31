/** The money in what's being hidden, and in what already is. Hiding never moves it, and the plan's totals still count it. */
import { type Cents, cents } from "../../domain/money";
import type { MonthCategory } from "../lib/plan";
import { categoryShown, type NamedGroup } from "./visibleGroups";

type Category = Pick<MonthCategory, "id" | "name" | "hidden" | "available">;
interface Group<C> {
  hidden: boolean;
  categories: C[];
}

/** One category with its group, or a whole group. */
export interface HideRequest {
  groupId: string;
  categoryId: string | null;
}

/** The categories with money that would be hidden. One that already is, by itself or with its group, isn't among them. */
export function hidingMoney<C extends Category>(group: Group<C>, categoryId: string | null): C[] {
  if (group.hidden) return [];
  return group.categories.filter((c) => (categoryId === null || c.id === categoryId) && !c.hidden && c.available > 0);
}

export const sumAvailable = (categories: Pick<Category, "available">[]): Cents =>
  cents(categories.reduce((total, c) => total + c.available, 0));

/** What the hidden categories that the plan leaves out have available. */
export const hiddenMoney = (groups: NamedGroup[]): Cents =>
  cents(
    groups.reduce(
      (total, g) => g.categories.reduce((sum, c) => (categoryShown(g, c) ? sum : sum + (c.available ?? 0)), total),
      0,
    ),
  );
