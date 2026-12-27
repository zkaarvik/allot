import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { countHidden, type NamedGroup, visibleGroups } from "./visibleGroups";

type Category = NamedGroup["categories"][number];

const category = (name: string, more: Partial<Category> = {}): Category => ({
  id: name,
  name,
  role: "spending",
  hidden: false,
  owed: cents(0),
  available: cents(0),
  ...more,
});
const group = (name: string, categories: Category[], hidden = false): NamedGroup => ({
  id: name,
  name,
  hidden,
  categories,
});
const shown = (groups: NamedGroup[]) => visibleGroups(groups).map((g) => [g.name, ...g.categories.map((c) => c.name)]);

describe("the groups and categories the plan shows", () => {
  it("leaves out hidden ones, with or without money", () => {
    const groups = [
      group("Everyday", [category("Groceries"), category("Gym", { hidden: true, available: cents(20_00) })]),
      group("Old", [category("Skiing")], true),
      group("Older", [], true),
    ];
    expect(shown(groups)).toEqual([["Everyday", "Groceries"]]);
    expect(countHidden(groups)).toBe(3);
  });

  it("shows a hidden category while it's overspent, so it can be covered", () => {
    const groups = [group("Everyday", [category("Gym", { hidden: true, available: cents(-45_00) })])];
    expect(shown(groups)).toEqual([["Everyday", "Gym"]]);
    expect(countHidden(groups)).toBe(0);
  });

  it("shows a hidden group with only its overspent categories", () => {
    const groups = [group("Old", [category("Skiing", { available: cents(-45_00) }), category("Golf")], true)];
    expect(shown(groups)).toEqual([["Old", "Skiing"]]);
    expect(countHidden(groups)).toBe(1);
  });

  it("shows a hidden category while it has shared spending to settle", () => {
    const groups = [group("Everyday", [category("Gym", { hidden: true, owed: cents(-10_00) })])];
    expect(shown(groups)).toEqual([["Everyday", "Gym"]]);
  });

  it("leaves out hidden ones while the month's figures load", () => {
    const { owed: _owed, available: _available, ...named } = category("Gym", { hidden: true });
    expect(shown([group("Everyday", [named])])).toEqual([["Everyday"]]);
  });
});
