/**
 * Reconciling an account (product plan §5.3): its cleared balance is compared with the bank's, any
 * difference can be put in as an adjustment, and what the bank has cleared is marked
 * reconciled. The mark is a record of what was compared; it doesn't stop anything being changed (D20).
 *
 * The first reconciliation after years of history marks thousands of transactions, so that's one
 * statement rather than a change per row. Each one takes the write's time as its `updated_at`, which is
 * how Undo finds them again: anything changed since is left alone. No index has that time, so Undo looks from the
 * earliest date marked, not through the account's whole history.
 */
import { and, desc, eq, gte, isNull, ne, sql } from "drizzle-orm";
import { type Cents, cents, formatMoney } from "../../domain/money";
import * as s from "../../db/schema";
import { notReconciled } from "../chunks";
import type { Db } from "../env";
import { created, type RowChange, updated } from "./changes";
import { conflict, invalid } from "./errors";
import { accountInPlan, incomeCategory, payeeNamed } from "./lookups";
import { lineRows, newTransaction, usableAccount } from "./transactions";
import { type ReconciledTransactions, runWrite, type WriteContext } from "./write";

/** The account's cleared transactions that aren't reconciled yet. */
const clearedIn = (accountId: string) =>
  and(
    eq(s.transactions.accountId, accountId),
    eq(s.transactions.cleared, "cleared"),
    notReconciled,
    isNull(s.transactions.deletedAt),
  );

/**
 * The account's cleared balance, what a reconciliation would mark and the earliest date in it, and what it leaves
 * until it's approved. The balance is the stored one, so what was reconciled before isn't read.
 */
async function clearedFigures(db: Db, accountId: string) {
  const t = s.transactions;
  const [row] = await db
    .select({
      clearedBalance: sql<number>`coalesce((select ${s.accountTotals.clearedBalance} from ${s.accountTotals} where ${s.accountTotals.accountId} = ${accountId}), 0)`,
      toReconcile: sql<number>`coalesce(sum(${t.needsReview} = 0), 0)`,
      earliest: sql<string | null>`min(CASE WHEN ${t.needsReview} = 0 THEN ${t.date} END)`,
      toApprove: sql<number>`coalesce(sum(${t.needsReview} = 1), 0)`,
    })
    .from(t)
    .where(clearedIn(accountId));
  return row ?? { clearedBalance: 0, toReconcile: 0, earliest: null, toApprove: 0 };
}

/** What the Reconcile dialog starts from, with the bank's own balance when the account is linked. */
export async function reconcileView(db: Db, planId: string, accountId: string) {
  const account = await accountInPlan(db, planId, accountId);
  const [bank] = await db
    .select({
      balance: s.connectionAccounts.balanceCurrent,
      at: s.connectionAccounts.balanceAt,
      name: s.connections.institutionName,
    })
    .from(s.accountSources)
    .innerJoin(s.connectionAccounts, eq(s.connectionAccounts.id, s.accountSources.connectionAccountId))
    .innerJoin(s.connections, eq(s.connections.id, s.connectionAccounts.connectionId))
    .where(
      and(
        eq(s.accountSources.accountId, account.id),
        isNull(s.accountSources.activeTo),
        ne(s.connections.status, "removed"),
      ),
    )
    .orderBy(desc(s.connectionAccounts.balanceAt))
    .limit(1);
  const { clearedBalance, toReconcile, toApprove } = await clearedFigures(db, account.id);
  return {
    clearedBalance,
    toReconcile,
    toApprove,
    lastReconciledAt: account.lastReconciledAt,
    lastReconciledBalance: account.lastReconciledBalance,
    bank: bank && bank.balance !== null ? { balance: bank.balance, at: bank.at, name: bank.name } : null,
  };
}

export interface ReconcileInput {
  /** The bank's balance, in Allot's sign: below zero for money owed. */
  balance: Cents;
  /** The cleared balance the person compared it with, so a change since is noticed. */
  clearedBalance: Cents;
  /** Put the difference in as a transaction. Without it, a difference is refused. */
  adjust?: boolean | undefined;
}

export function reconcile(ctx: WriteContext, accountId: string, input: ReconcileInput) {
  return runWrite(ctx, async (scope) => {
    const { db, plan, now, today } = scope;
    const account = await usableAccount(db, plan.id, accountId);
    const figures = await clearedFigures(db, account.id);
    if (figures.clearedBalance !== input.clearedBalance) {
      throw conflict(
        "balance_changed",
        `The cleared balance of ${account.name} has changed to ${formatMoney(cents(figures.clearedBalance), plan.currency)}. Compare the balances again.`,
      );
    }
    const difference = cents(input.balance - figures.clearedBalance);
    if (difference !== 0 && !input.adjust) {
      throw invalid(
        "balance_differs",
        `The bank's balance and Allot's cleared balance differ by ${formatMoney(cents(Math.abs(difference)), plan.currency)}.`,
      );
    }

    const changes: RowChange[] = [];
    if (difference !== 0) {
      // As YNAB does: in a budget account the difference comes out of, or goes to, Waiting for a job.
      const income = account.onBudget ? await incomeCategory(db, plan.id, now) : null;
      const payee = await payeeNamed(db, plan.id, "Balance adjustment", now);
      const adjustment = newTransaction(scope, {
        accountId: account.id,
        date: today,
        amount: difference,
        payeeId: payee.payeeId,
        cleared: "reconciled",
        source: "adjustment",
      });
      changes.push(
        ...(income?.changes ?? []),
        ...payee.changes,
        created("transactions", adjustment),
        ...lineRows(scope, adjustment, [{ categoryId: income?.categoryId ?? null, amount: difference }]).map((l) =>
          created("transaction_lines", l),
        ),
      );
    }
    changes.push(
      updated("accounts", account, {
        ...account,
        lastReconciledAt: now,
        lastReconciledBalance: input.balance,
        updatedAt: now,
      }),
    );

    const t = s.transactions;
    const mark = db
      .update(t)
      .set({ cleared: "reconciled", updatedAt: now })
      .where(and(clearedIn(account.id), eq(t.needsReview, false)));
    const adjusted = difference === 0 ? "" : `, with an adjustment of ${formatMoney(difference, plan.currency)}`;
    return {
      value: { reconciled: figures.toReconcile, adjustment: difference },
      changes,
      extra: [mark],
      locked: { accountId: account.id, at: now, from: figures.earliest ?? today },
      registerUnknown: true,
      action: "account.reconcile",
      summary: `Reconciled ${account.name} at ${formatMoney(input.balance, plan.currency)}${adjusted}`,
    };
  });
}

/** Takes the mark off what a reconciliation marked, for Undo. */
export function unreconcileStatement(db: Db, marked: ReconciledTransactions, now: number) {
  const t = s.transactions;
  return db
    .update(t)
    .set({ cleared: "cleared", updatedAt: now })
    .where(
      and(
        eq(t.accountId, marked.accountId),
        marked.from ? gte(t.date, marked.from) : undefined,
        eq(t.cleared, "reconciled"),
        eq(t.updatedAt, marked.at),
      ),
    );
}
