import { expect, it } from "vitest";
import { chosenGroups } from "./starterCategories";

const bills = { name: "Bills", categories: [{ name: "Rent", ticked: true }] };

it("puts categories in the plan's own group of that name", () => {
  expect(chosenGroups([bills], [{ id: "g1", name: "bills" }])).toEqual([
    { id: "g1", name: "bills", categories: ["Rent"] },
  ]);
});

it("adds only what's ticked, and no empty groups", () => {
  expect(
    chosenGroups(
      [
        {
          name: "Bills",
          categories: [
            { name: " Rent ", ticked: true },
            { name: "Phone", ticked: false },
          ],
        },
        { name: "Fun", categories: [{ name: "Hobbies", ticked: false }] },
      ],
      [],
    ),
  ).toEqual([{ name: "Bills", categories: ["Rent"] }]);
});
