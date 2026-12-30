import type { AccountSummary } from "./plan";

interface Group {
  system: string | null;
  categories: readonly unknown[];
}

/**
 * Whether a plan has an account and a category, so Getting started has nothing left to ask for. What isn't known, such
 * as when it can't be read, counts as there. Income's categories don't count: money isn't assigned to them.
 */
export const planStarted = (accounts: readonly AccountSummary[] | undefined, groups: readonly Group[] | undefined) =>
  accounts?.length !== 0 && (!groups || groups.some((g) => g.system !== "income" && g.categories.length > 0));
