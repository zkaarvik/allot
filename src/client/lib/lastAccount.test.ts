import { describe, expect, it } from "vitest";
import { startingAccount } from "./lastAccount";

const account = (id: string, fields: { closed?: boolean; onBudget?: boolean } = {}) => ({
  id,
  closed: false,
  onBudget: true,
  ...fields,
});

describe("the account a new transaction starts in", () => {
  const accounts = [
    account("tfsa", { onBudget: false }),
    account("old", { closed: true }),
    account("chequing"),
    account("visa"),
  ];

  it("is the last one used", () => {
    expect(startingAccount(accounts, "visa")?.id).toBe("visa");
  });

  it("is the first open budget account when the last one is closed, gone or not known", () => {
    for (const last of ["old", "removed", null]) expect(startingAccount(accounts, last)?.id).toBe("chequing");
  });

  it("is a tracking account when that's all there is", () => {
    expect(startingAccount(accounts.slice(0, 2), null)?.id).toBe("tfsa");
    expect(startingAccount([], null)).toBeUndefined();
  });
});
