/** Accounts (product plan §4.1, §4.4). */
import { and, eq, isNull, max, or, sum } from "drizzle-orm";
import { type Cents, cents, formatMoney } from "../../domain/money";
import { monthOf } from "../../domain/months";
import { sameName, STARTING_BALANCE } from "../../domain/words";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { type Found, together } from "../together";
import { created, type RowChange, updated } from "./changes";
import { conflict, invalid } from "./errors";
import { accountInPlan, incomeCategory, payeeNamed, reorder, stamp } from "./lookups";
import { newId, runWrite, type WriteContext } from "./write";

/** Kinds that are budget accounts unless the person says otherwise (product plan §4.1). */
const BUDGET_KINDS: readonly s.AccountKind[] = ["chequing", "savings", "cash", "credit_card"];

export interface CreateAccountInput {
  name: string;
  kind: s.AccountKind;
  /** Defaults by kind: chequing, savings, cash and credit cards are budget accounts. */
  onBudget?: boolean;
  /** The balance on `date`. Negative for a card's debt. */
  startingBalance: Cents;
  /** The date of the starting balance, `YYYY-MM-DD`. Defaults to today. */
  date?: string;
}

/** Refuses a name another of the plan's accounts has, closed ones too. `exceptId` is the one being renamed. */
async function refuseTakenName(db: Db, planId: string, name: string, exceptId?: string) {
  const accounts = await db
    .select({ id: s.accounts.id, name: s.accounts.name, closed: s.accounts.closed })
    .from(s.accounts)
    .where(eq(s.accounts.planId, planId));
  const taken = accounts.find((a) => a.id !== exceptId && sameName(a.name, name));
  if (taken)
    throw conflict(
      "account_exists",
      taken.closed
        ? `There's already a closed account called ${taken.name}. Reopen ${taken.name}, or choose another name.`
        : `There's already an account called ${taken.name}. Choose another name.`,
    );
}

export function createAccount(ctx: WriteContext, input: CreateAccountInput) {
  return runWrite(ctx, async ({ db, plan, user, now, today }) => {
    const name = input.name.trim();
    if (!name) throw invalid("name_required", "Give the account a name.");
    await refuseTakenName(db, plan.id, name);
    const onBudget = input.onBudget ?? BUDGET_KINDS.includes(input.kind);
    const isCard = input.kind === "credit_card";
    if (isCard && !onBudget) throw invalid("card_on_budget", "A credit card must be a budget account.");
    const date = input.date ?? today;
    monthOf(date);

    const account: s.Account = {
      id: newId(now),
      planId: plan.id,
      name,
      kind: input.kind,
      onBudget,
      closed: false,
      // After the plan's other accounts, so the list keeps the order they were added in.
      sort:
        ((
          await db
            .select({ last: max(s.accounts.sort) })
            .from(s.accounts)
            .where(eq(s.accounts.planId, plan.id))
        )[0]?.last ?? -1) + 1,
      lastReconciledAt: null,
      lastReconciledBalance: null,
      ynabId: null,
      csvMapping: null,
      ...stamp(now),
    };
    const changes: RowChange[] = [created("accounts", account)];

    if (input.startingBalance !== 0) {
      // A budget account's starting balance is income, so it waits for a job. A card's starting debt is
      // negative income, so it shows as "Waiting for a job" below $0 until it's covered (product plan
      // §4.4). Tracking accounts need no category.
      let categoryId: string | null = null;
      if (onBudget) {
        const income = await incomeCategory(db, plan.id, now);
        changes.push(...income.changes);
        categoryId = income.categoryId;
      }
      const payee = await payeeNamed(db, plan.id, STARTING_BALANCE, now);
      changes.push(...payee.changes);
      const transaction: s.Transaction = {
        id: newId(now),
        planId: plan.id,
        accountId: account.id,
        date,
        amount: input.startingBalance,
        payeeId: payee.payeeId,
        payeeRaw: null,
        memo: null,
        status: "posted",
        cleared: "cleared",
        needsReview: false,
        transferTransactionId: null,
        scheduledId: null,
        source: "adjustment",
        externalId: null,
        pendingExternalId: null,
        connectionAccountId: null,
        vanishedAt: null,
        deletedAt: null,
        createdBy: user.id,
        ...stamp(now),
      };
      changes.push(created("transactions", transaction));
      changes.push(
        created("transaction_lines", {
          id: newId(now),
          transactionId: transaction.id,
          planId: plan.id,
          categoryId,
          amount: input.startingBalance,
          memo: null,
          month: monthOf(date),
          ...stamp(now),
        }),
      );
    }

    const balance = input.startingBalance !== 0 ? ` with ${formatMoney(input.startingBalance, plan.currency)}` : "";
    return { value: account, changes, action: "account.create", summary: `Added ${name}${balance}` };
  });
}

export interface UpdateAccountInput {
  name?: string;
  sort?: number;
  closed?: boolean;
}

/** The bank account feeding an account, with the names to call it by. */
async function activeSource(db: Db, accountId: string) {
  const [found] = await db
    .select({ source: s.accountSources, bank: s.connectionAccounts.name, institution: s.connections.institutionName })
    .from(s.accountSources)
    .innerJoin(s.connectionAccounts, eq(s.connectionAccounts.id, s.accountSources.connectionAccountId))
    .innerJoin(s.connections, eq(s.connections.id, s.connectionAccounts.connectionId))
    .where(and(eq(s.accountSources.accountId, accountId), isNull(s.accountSources.activeTo)));
  return found;
}

/** Finds what `refuseClosing` needs to know about an account. Finds nothing without one. */
export const closingReads = (db: Db, planId: string, accountId: string | undefined) => ({
  closingBalance: accountId
    ? db
        .select({ balance: sum(s.transactions.amount) })
        .from(s.transactions)
        .where(and(eq(s.transactions.accountId, accountId), isNull(s.transactions.deletedAt)))
    : null,
  closingScheduled: accountId
    ? db
        .select({ id: s.scheduledTransactions.id })
        .from(s.scheduledTransactions)
        .where(
          and(
            eq(s.scheduledTransactions.planId, planId),
            isNull(s.scheduledTransactions.deletedAt),
            or(
              eq(s.scheduledTransactions.accountId, accountId),
              eq(s.scheduledTransactions.transferAccountId, accountId),
            ),
          ),
        )
        .limit(1)
    : null,
});

/** Refuses to close an account with money or scheduled transactions in it, given what `closingReads` found. */
export function refuseClosing(
  { name }: Pick<s.Account, "name">,
  currency: string,
  found: Found<ReturnType<typeof closingReads>>,
) {
  // A closed account is kept for history, but money left in it would drop out of the plan's accounts.
  const balance = cents(Number(found.closingBalance[0]?.balance ?? 0));
  if (balance !== 0)
    throw invalid(
      "balance_not_zero",
      `${name} has a balance of ${formatMoney(balance, currency)}. Move the money out or record a final transaction to bring ${name} to ${formatMoney(cents(0), currency)}, then close it.`,
    );
  if (found.closingScheduled.length > 0)
    throw invalid(
      "has_scheduled",
      `${name} still has scheduled transactions. Delete them or move them to another account, then close ${name}.`,
    );
}

/**
 * Renames, reorders or closes an account. Its kind and budget status are fixed once created. Closing it stops its bank
 * from adding to it. So does reopening one that was closed while its bank still fed it: what the bank sent meanwhile
 * was passed over, so carrying on would leave a gap no one was told of.
 */
export function updateAccount(ctx: WriteContext, accountId: string, input: UpdateAccountInput) {
  return runWrite(ctx, async ({ db, plan, now, today }) => {
    const before = await accountInPlan(db, plan.id, accountId);
    const name = input.name?.trim() ?? before.name;
    if (!name) throw invalid("name_required", "Give the account a name.");
    // One that shares its name already, such as from YNAB, can still change in other ways.
    if (name !== before.name) await refuseTakenName(db, plan.id, name, before.id);
    if (input.closed && !before.closed)
      refuseClosing(before, plan.currency, await together(db, closingReads(db, plan.id, before.id)));
    const after: s.Account = {
      ...before,
      name,
      sort: input.sort ?? before.sort,
      closed: input.closed ?? before.closed,
      updatedAt: now,
    };
    const feed = after.closed !== before.closed ? await activeSource(db, before.id) : undefined;
    const stopped = after.closed && feed ? feed : undefined;
    const summary =
      after.closed !== before.closed
        ? `${after.closed ? "Closed" : "Reopened"} ${name}${stopped ? ` and stopped bringing in transactions from ${stopped.institution} ${stopped.bank}` : ""}`
        : name !== before.name
          ? `Renamed ${before.name} to ${name}`
          : `Moved ${name}`;
    const changes: RowChange[] = [updated("accounts", before, after)];
    if (feed)
      changes.push(updated("account_sources", feed.source, { ...feed.source, activeTo: today, updatedAt: now }));
    return { value: after, changes, action: stopped ? "account.close_linked" : "account.update", summary };
  });
}

/** Puts the plan's accounts in the given order. Budget accounts still list before tracking accounts. */
export function orderAccounts(ctx: WriteContext, accountIds: string[]) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const accounts = await db.select().from(s.accounts).where(eq(s.accounts.planId, plan.id));
    const changes = reorder(accounts, accountIds, now).map(([before, after]) => updated("accounts", before, after));
    return { value: { accountIds }, changes, action: "account.order", summary: "Reordered the accounts" };
  });
}
