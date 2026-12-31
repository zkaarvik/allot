import { expect, it } from "vitest";
import type { AccountSummary } from "./plan";
import { planStarted } from "./planStarted";

const accounts = [{ id: "a1" } as AccountSummary];
const group = (system: string | null, ...categories: string[]) => ({ system, categories });

it("needs an account and a category", () => {
  expect(planStarted([], [])).toBe(false);
  expect(planStarted(accounts, [])).toBe(false);
  expect(planStarted([], [group(null, "Rent")])).toBe(false);
  expect(planStarted(accounts, [group(null, "Rent")])).toBe(true);
});

it("doesn't count an empty group, or income's categories", () => {
  expect(planStarted(accounts, [group(null), group("income", "Income")])).toBe(false);
});

it("takes what isn't known as there", () => {
  expect(planStarted(undefined, undefined)).toBe(true);
  expect(planStarted(accounts, undefined)).toBe(true);
  expect(planStarted(undefined, [group(null, "Rent")])).toBe(true);
  expect(planStarted([], undefined)).toBe(false);
  expect(planStarted(undefined, [])).toBe(false);
});
