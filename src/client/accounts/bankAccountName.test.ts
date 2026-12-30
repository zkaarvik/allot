import { expect, it } from "vitest";
import { bankAccountName, bankAccountNames } from "./bankAccountName";

it("keeps the bank's name unless another account has it", () => {
  const bank = { name: "Chequing", mask: "1234" };
  expect(bankAccountName(bank, ["Savings"])).toBe("Chequing");
  expect(bankAccountName(bank, ["chequing"])).toBe("Chequing 1234");
  expect(bankAccountName(bank, ["Chequing", "Chequing 1234"])).toBe("Chequing 1234 (2)");
  expect(bankAccountName({ name: "Chequing", mask: null }, ["Chequing", "Chequing (2)"])).toBe("Chequing (3)");
});

it("tells accounts linked together apart", () => {
  const names = bankAccountNames(
    [
      { connectionAccountId: "a", name: "Savings", mask: "1111" },
      { connectionAccountId: "b", name: "Savings", mask: "2222" },
    ],
    ["Chequing"],
  );
  expect([...names]).toEqual([
    ["a", "Savings"],
    ["b", "Savings 2222"],
  ]);
});
