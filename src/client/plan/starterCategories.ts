import { sameName } from "../../domain/words";

/** Categories to choose from for a new plan. The ones most people have start ticked. */
export interface StarterGroup {
  name: string;
  categories: { name: string; ticked: boolean }[];
}

const on = (name: string) => ({ name, ticked: true });
const off = (name: string) => ({ name, ticked: false });

export const STARTER_GROUPS: readonly StarterGroup[] = [
  {
    name: "Bills",
    categories: [
      on("Rent"),
      off("Mortgage"),
      on("Electricity"),
      on("Phone"),
      on("Internet"),
      on("Insurance"),
      off("Subscriptions"),
    ],
  },
  {
    name: "Everyday",
    categories: [
      on("Groceries"),
      on("Dining out"),
      on("Transit"),
      off("Gas"),
      on("Household"),
      off("Childcare"),
      off("Pets"),
    ],
  },
  {
    name: "Now and then",
    categories: [on("Medical and dental"), on("Clothing"), on("Gifts"), off("Car repairs"), off("Home repairs")],
  },
  { name: "Fun", categories: [on("Entertainment"), off("Hobbies"), off("Sports")] },
  { name: "Savings", categories: [on("Emergency fund"), on("Travel"), off("Retirement")] },
];

/**
 * What to add: each group with its ticked categories, leaving out groups with none. Categories go in the group of
 * that name if the plan has one already (`inPlan`), such as an empty one.
 */
export function chosenGroups(
  groups: readonly StarterGroup[],
  inPlan: readonly { id: string; name: string }[],
): { id?: string; name: string; categories: string[] }[] {
  return groups
    .map((g) => {
      const existing = inPlan.find((p) => sameName(p.name, g.name));
      return {
        ...(existing && { id: existing.id }),
        name: existing?.name ?? g.name,
        categories: g.categories.filter((c) => c.ticked).map((c) => c.name.trim()),
      };
    })
    .filter((g) => g.categories.length > 0);
}
