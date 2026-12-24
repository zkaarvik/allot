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

/** What to add: each group with its ticked categories, leaving out groups with none. */
export function chosenGroups(groups: readonly StarterGroup[]): { name: string; categories: string[] }[] {
  return groups
    .map((g) => ({ name: g.name, categories: g.categories.filter((c) => c.ticked).map((c) => c.name.trim()) }))
    .filter((g) => g.categories.length > 0);
}
