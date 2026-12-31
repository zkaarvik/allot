/**
 * Adding a new account for a bank account, then having the bank account feed it, are two requests. What was added is
 * kept between them, so when the second one fails, trying again uses that account instead of adding another. The dialog
 * for linking a bank and the Bank links screen share it.
 */
import type { AccountKind } from "../../db/schema";
import { addDays } from "../../domain/dates";
import { createAccount } from "../lib/connections";
import { keep, kept, useKept } from "../lib/kept";
import type { AccountSummary } from "../lib/plan";
import { accountKindOptions } from "./KindSelect";

/** A new account being added for a bank account, until the bank account feeds it. */
interface NewAccount {
  /** The same for each try, so one whose answer was lost doesn't add the account twice. */
  key: string;
  /** The day it starts and the bank's balance then, which stay the same however late it's tried again. */
  date: string;
  startingBalance: number;
  /** Null until Allot has answered that it's added. */
  addedId: string | null;
}

/** An account that was added, and the day its bank transactions start. */
export interface Added {
  id: string;
  from: string;
}

const none: Record<string, NewAccount> = {};
/** By `connectionAccountId`. Kept when the screen or dialog closes, since the account stays in the plan. */
const keyFor = (planId: string) => `new-accounts ${planId}`;

/** The bank's balance starts the account, so its transactions come from the day after and none counts twice. */
const added = (id: string, date: string): Added => ({ id, from: addDays(date, 1) });

/** The account an earlier try added for a bank account that doesn't feed it yet. */
export function addedAccount(planId: string, connectionAccountId: string): Added | null {
  const before = kept(keyFor(planId), none)[connectionAccountId];
  return before?.addedId ? added(before.addedId, before.date) : null;
}

/** The same, from the plan's accounts, if it's still open. */
export function useAddedAccount(planId: string, connectionAccountId: string, accounts: readonly AccountSummary[]) {
  const [all] = useKept(keyFor(planId), none);
  return accounts.find((a) => a.id === all[connectionAccountId]?.addedId && !a.closed);
}

/** Adds a new account for a bank account. A try after one that got no answer is the same request again. */
export async function addNewAccount(
  planId: string,
  bank: { connectionAccountId: string; balanceCurrent: number | null },
  { name, kind, today }: { name: string; kind: AccountKind; today: string },
): Promise<Added & { name: string }> {
  const id = bank.connectionAccountId;
  const save = (account: NewAccount) => keep(keyFor(planId), none, (all) => ({ ...all, [id]: account }));
  const before = kept(keyFor(planId), none)[id];
  const adding: NewAccount =
    before && !before.addedId
      ? before
      : { key: crypto.randomUUID(), date: today, startingBalance: bank.balanceCurrent ?? 0, addedId: null };
  save(adding);
  const { value } = await createAccount(
    planId,
    {
      name,
      kind,
      onBudget: accountKindOptions.find((k) => k.id === kind)?.budget ?? false,
      startingBalance: adding.startingBalance,
      date: adding.date,
    },
    adding.key,
  );
  save({ ...adding, addedId: value.id });
  // The first try's name, if that one was saved but its answer was lost.
  return { ...added(value.id, adding.date), name: value.name };
}

/** Once a bank account's choice is saved, a new account is like any other, whichever bank account feeds it. */
export function forgetNewAccount(planId: string, connectionAccountId: string, accountId: string) {
  keep(keyFor(planId), none, (all) =>
    Object.fromEntries(
      Object.entries(all).filter(([bankId, a]) => bankId !== connectionAccountId && a.addedId !== accountId),
    ),
  );
}
