/** The account the last transaction was added to, remembered on this device for each plan. */
import type { AccountSummary } from "./plan";

const key = (planId: string) => `allot-last-account:${planId}`;

export function lastAccount(planId: string): string | null {
  try {
    return localStorage.getItem(key(planId));
  } catch {
    return null;
  }
}

export function rememberAccount(planId: string, accountId: string) {
  try {
    localStorage.setItem(key(planId), accountId);
  } catch {
    // Without storage, a new transaction starts in the first account.
  }
}

/** Where a new transaction starts: the last account used while it's open, else the first open budget account, else any open one. */
export function startingAccount<T extends Pick<AccountSummary, "id" | "closed" | "onBudget">>(
  accounts: readonly T[],
  last: string | null,
): T | undefined {
  const open = accounts.filter((a) => !a.closed);
  return open.find((a) => a.id === last) ?? open.find((a) => a.onBudget) ?? open[0];
}
