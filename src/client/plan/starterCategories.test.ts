import { expect, it } from "vitest";
import { chosenGroups } from "./starterCategories";

it("adds only what's ticked, and no empty groups", () => {
  expect(
    chosenGroups([
      {
        name: "Bills",
        categories: [
          { name: " Rent ", ticked: true },
          { name: "Phone", ticked: false },
        ],
      },
      { name: "Fun", categories: [{ name: "Hobbies", ticked: false }] },
    ]),
  ).toEqual([{ name: "Bills", categories: ["Rent"] }]);
});
