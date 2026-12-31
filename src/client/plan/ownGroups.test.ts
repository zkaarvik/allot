import { expect, it } from "vitest";
import { repeatedName } from "./ownGroups";

it("finds the second of two groups with the same name", () => {
  const groups = [
    { name: "Bills", categories: ["Rent", ""] },
    { name: "", categories: [""] },
    { name: " bills ", categories: ["Phone", ""] },
  ];
  expect(repeatedName(groups)).toEqual({ at: 2, name: "bills" });
});

it("finds the second of two categories with the same name in a group", () => {
  expect(repeatedName([{ name: "Bills", categories: ["Rent", "Phone", "rent", ""] }])).toEqual({
    at: 0,
    index: 2,
    name: "rent",
  });
});

it("lets the same category be in two groups, and leaves blanks alone", () => {
  expect(
    repeatedName([
      { name: "Mine", categories: ["Gifts", "", ""] },
      { name: "Ours", categories: ["Gifts", ""] },
    ]),
  ).toBeNull();
});
