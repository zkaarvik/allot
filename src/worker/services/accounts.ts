/** Accounts (product plan §4.1, §4.4). */
import { and, eq, isNull, max, or, sum } from "drizzle-orm";
import { type Cents, cents, formatMoney } from "../../domain/money";
import { monthOf } from "../../domain/months";
import * as s from "../../db/schema";
import { created, type RowChange, updated } from "./changes";
import { invalid } from "./errors";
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

export function createAccount(ctx: WriteContext, input: CreateAccountInput) {
  return runWrite(ctx, async ({ db, plan, user, now, today }) => {
    const name = input.name.trim();
    if (!name) throw invalid("name_required", "Give the account a name.");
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
      const payee = await payeeNamed(db, plan.id, "Starting balance", now);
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
        approvedAmount: null,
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

/** Renames, reorders or closes an account. Its kind and budget status are fixed once created. */
export function updateAccount(ctx: WriteContext, accountId: string, input: UpdateAccountInput) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const before = await accountInPlan(db, plan.id, accountId);
    const name = input.name?.trim() ?? before.name;
    if (!name) throw invalid("name_required", "Give the account a name.");
    if (input.closed && !before.closed) {
      // A closed account is kept for history, but money left in it would drop out of the plan's accounts.
      const [row] = await db
        .select({ balance: sum(s.transactions.amount) })
        .from(s.transactions)
        .where(and(eq(s.transactions.accountId, before.id), isNull(s.transactions.deletedAt)));
      const balance = cents(Number(row?.balance ?? 0));
      if (balance !== 0) {
        throw invalid(
          "balance_not_zero",
          `${before.name} has a balance of ${formatMoney(balance, plan.currency)}. Move the money out or record a final transaction to bring ${before.name} to ${formatMoney(cents(0), plan.currency)}, then close it.`,
        );
      }
    }
    if (input.closed && !before.closed) {
      const [upcoming] = await db
        .select({ id: s.scheduledTransactions.id })
        .from(s.scheduledTransactions)
        .where(
          and(
            eq(s.scheduledTransactions.planId, plan.id),
            isNull(s.scheduledTransactions.deletedAt),
            or(
              eq(s.scheduledTransactions.accountId, before.id),
              eq(s.scheduledTransactions.transferAccountId, before.id),
            ),
          ),
        )
        .limit(1);
      if (upcoming)
        throw invalid(
          "has_scheduled",
          `${before.name} still has scheduled transactions. Delete them or move them to another account, then close ${before.name}.`,
        );
    }
    const after: s.Account = {
      ...before,
      name,
      sort: input.sort ?? before.sort,
      closed: input.closed ?? before.closed,
      updatedAt: now,
    };
    const summary =
      after.closed !== before.closed
        ? `${after.closed ? "Closed" : "Reopened"} ${name}`
        : name !== before.name
          ? `Renamed ${before.name} to ${name}`
          : `Moved ${name}`;
    return { value: after, changes: [updated("accounts", before, after)], action: "account.update", summary };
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
