/**
 * Approving transactions in their accounts (product plan §5.2, D30): approve them (choosing a category
 * on the way), make two of them a transfer, join one to the same one from YNAB, and dismiss the note about pending ones the bank removed.
 * Each is one write with Undo.
 */
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { needsCategory } from "../../domain/approvals";
import { dayLabel } from "../../domain/dates";
import { cents, formatMoney } from "../../domain/money";
import { monthOf } from "../../domain/months";
import * as s from "../../db/schema";
import { among, checked, chunks } from "../chunks";
import { created, deleted, type RowChange, updated } from "./changes";
import { conflict, invalid, notFound } from "./errors";
import { accountInPlan, categoriesRead, categoryNotFound, transactionInPlan } from "./lookups";
import { bankData } from "./bankSync";
import {
  itemsFrom,
  itemsOnLines,
  itemsOnTransactionsRead,
  refuseSettlementChange,
  sharedChangesForDelete,
  sharedLineChanges,
} from "./sharedItems";
import { lineRows, transferSides } from "./transactions";
import { runWrite, type WriteContext, type WriteScope } from "./write";

/** The most transactions one approval sends, so its batch stays small. */
export const APPROVE_LIMIT = 100;

export interface ApproveItem {
  transactionId: string;
  /** The category to give its one line on the way, such as the suggested one. */
  categoryId?: string | null;
}

async function rowsIn<T extends { id: string }>(ids: string[], read: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const rows: T[] = [];
  for (const part of chunks(ids)) rows.push(...(await read(part)));
  return rows;
}

function label(payee: string | null, t: s.Transaction, today: string) {
  return `${payee ?? "the transaction"} on ${dayLabel(t.date, today)}`;
}

/**
 * Approves transactions waiting in their accounts. One that still needs a category is refused, naming
 * it. Ones already approved, or deleted since, are passed over; if that leaves none, nothing is written.
 */
export function approve(ctx: WriteContext, items: ApproveItem[]) {
  const ids = [...new Set(items.map((i) => i.transactionId))];
  const chosen = new Map(items.map((i) => [i.transactionId, i.categoryId]));
  const { db, planId } = ctx;
  const reads = {
    transactions: db
      .select({ t: s.transactions, payee: s.payees.name })
      .from(s.transactions)
      .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
      .where(and(among(s.transactions.id, ids), checked(s.transactions.planId, planId))),
    lines: db.select().from(s.transactionLines).where(among(s.transactionLines.transactionId, ids)),
    planAccounts: db.select().from(s.accounts).where(eq(s.accounts.planId, planId)),
    otherSides: db
      .select({ id: s.transactions.id, accountId: s.transactions.accountId })
      .from(s.transactions)
      .where(
        inArray(
          s.transactions.id,
          db
            .select({ id: s.transactions.transferTransactionId })
            .from(s.transactions)
            .where(among(s.transactions.id, ids)),
        ),
      ),
    chosen: categoriesRead(
      db,
      planId,
      [...chosen.values()].flatMap((id) => id ?? []),
    ),
  };
  const build = async ({ plan, now, today, found: all }: WriteScope<typeof reads>) => {
    const found = all.transactions;
    const waiting = found.filter((r) => r.t.needsReview && r.t.deletedAt === null);
    if (waiting.length === 0) {
      if (found.length < ids.length) throw notFound("transaction_not_found", "This transaction isn't in the plan.");
      throw conflict(
        "already_approved",
        ids.length === 1 ? "This transaction is already approved." : "These transactions are already approved.",
      );
    }

    const accounts = new Map(all.planAccounts.map((a) => [a.id, a]));
    const otherAccount = new Map(all.otherSides.map((o) => [o.id, o.accountId]));
    const categories = new Set(all.chosen.map((c) => c.id));

    const changes: RowChange[] = [];
    for (const { t, payee } of waiting) {
      const account = accounts.get(t.accountId)!;
      const otherAccountId = t.transferTransactionId ? otherAccount.get(t.transferTransactionId) : undefined;
      const otherOnBudget = otherAccountId ? (accounts.get(otherAccountId)?.onBudget ?? true) : null;
      let own = all.lines.filter((l) => l.transactionId === t.id);

      const categoryId = chosen.get(t.id);
      if (categoryId) {
        const takesCategory = account.onBudget && otherOnBudget !== true;
        if (!takesCategory) throw invalid("category_not_allowed", `${label(payee, t, today)} doesn't take a category.`);
        if (own.length !== 1)
          throw invalid(
            "is_split",
            `${label(payee, t, today)} is split. Choose each line's category in the transaction.`,
          );
        if (!categories.has(categoryId)) throw categoryNotFound();
        const line = own[0]!;
        if (line.categoryId !== categoryId) {
          const after = { ...line, categoryId, updatedAt: now };
          changes.push(updated("transaction_lines", line, after));
          own = [after];
        }
      }

      if (needsCategory({ onBudget: account.onBudget, otherOnBudget, lines: own })) {
        throw invalid("category_needed", `Choose a category for ${label(payee, t, today)} before approving it.`, {
          transactionId: t.id,
        });
      }
      changes.push(updated("transactions", t, { ...t, needsReview: false, updatedAt: now }));
    }

    const accountNames = [...new Set(waiting.map((r) => accounts.get(r.t.accountId)!.name))];
    const where = accountNames.length === 1 ? accountNames[0]! : `${accountNames.length} accounts`;
    const only = waiting.length === 1 ? waiting[0]! : null;
    return {
      value: { approved: waiting.map((r) => r.t.id) },
      changes,
      action: only ? "transaction.approve" : "transaction.approve_many",
      summary: only
        ? `Approved ${formatMoney(cents(only.t.amount), plan.currency)}${only.payee ? ` at ${only.payee}` : ""} in ${where}`
        : `Approved ${waiting.length} transactions in ${where}`,
    };
  };
  return runWrite(ctx, build, reads);
}

/**
 * Makes two transactions the sides of one transfer, such as a chequing debit and a card's payment
 * credit, and approves both. The transfer takes the date the money left. A transfer to or from a
 * tracking account needs a category: the one given, else the budget side's own.
 */
export function pairAsTransfer(
  ctx: WriteContext,
  input: { transactionId: string; otherTransactionId: string; categoryId?: string | null },
) {
  return runWrite(ctx, async (scope) => {
    const { db, plan, now } = scope;
    if (input.transactionId === input.otherTransactionId)
      throw invalid("same_transaction", "Choose two different transactions.");
    const one = await transactionInPlan(db, plan.id, input.transactionId);
    const two = await transactionInPlan(db, plan.id, input.otherTransactionId);
    for (const t of [one, two]) {
      if (t.transferTransactionId) throw invalid("is_transfer", "One of these is already a transfer.");
    }
    if (one.amount === 0 || one.amount !== -two.amount) {
      throw invalid(
        "amounts_differ",
        "A transfer's two sides move the same amount, out of one account and into the other.",
      );
    }
    await refuseSettlementChange(db, [one, two], "it can't become a transfer");
    const [out, into] = one.amount < 0 ? [one, two] : [two, one];
    const outLines = await db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, out.id));
    const intoLines = await db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, into.id));
    if (outLines.length > 1 || intoLines.length > 1)
      throw invalid("is_split", "A split transaction can't become one side of a transfer.");

    const fromAccount = await accountInPlan(db, plan.id, out.accountId);
    const toAccount = await accountInPlan(db, plan.id, into.accountId);
    const budgetSideCategory = (fromAccount.onBudget ? outLines : intoLines)[0]?.categoryId ?? null;
    const crossesBudget = fromAccount.onBudget !== toAccount.onBudget;
    const sides = await transferSides(db, plan, {
      fromAccountId: out.accountId,
      toAccountId: into.accountId,
      amount: cents(into.amount),
      date: out.date,
      categoryId: crossesBudget ? (input.categoryId ?? budgetSideCategory) : null,
    });

    const outAfter: s.Transaction = { ...out, transferTransactionId: into.id, needsReview: false, updatedAt: now };
    const intoAfter: s.Transaction = {
      ...into,
      transferTransactionId: out.id,
      date: out.date,
      needsReview: false,
      updatedAt: now,
    };
    const items = await itemsOnLines(
      db,
      [...outLines, ...intoLines].map((l) => l.id),
    );
    const changes: RowChange[] = [
      updated("transactions", out, outAfter),
      updated("transactions", into, intoAfter),
      // A shared line that becomes a transfer isn't spending any more: its To share item goes.
      ...sharedLineChanges(items, { date: out.date, description: "" }, [], [...outLines, ...intoLines], now),
      ...[...outLines, ...intoLines].map((l) => deleted("transaction_lines", l)),
      ...lineRows(scope, outAfter, sides.fromLines).map((l) => created("transaction_lines", l)),
      ...lineRows(scope, intoAfter, sides.toLines).map((l) => created("transaction_lines", l)),
    ];
    return {
      value: { from: outAfter, to: intoAfter },
      changes,
      action: "transfer.pair",
      summary: `Made a transfer of ${formatMoney(cents(into.amount), plan.currency)} from ${sides.from.name} to ${sides.to.name}`,
    };
  });
}

/**
 * Joins a bank transaction waiting to be approved to the one already in its account that it is, such as
 * YNAB's under another name (technical design §9.7). The one that was there stays, with its payee,
 * category and approval, and takes the bank's link, as when a sync matches them; the bank's goes.
 */
export function joinSame(ctx: WriteContext, input: { transactionId: string; sameAsId: string }) {
  return runWrite(ctx, async ({ db, plan, now, today }) => {
    const bank = await transactionInPlan(db, plan.id, input.transactionId);
    const kept = await transactionInPlan(db, plan.id, input.sameAsId);
    if (bank.id === kept.id) throw invalid("same_transaction", "Choose two different transactions.");
    if (!bank.connectionAccountId || !bank.externalId || (bank.source !== "bank" && bank.source !== "file")) {
      throw invalid("not_from_bank", "Only a transaction the bank sent can be joined to another.");
    }
    if (bank.transferTransactionId)
      throw invalid("is_transfer", "This is one side of a transfer, so it can't be joined to another transaction.");
    if (kept.connectionAccountId)
      throw conflict("already_matched", "The bank has already sent the other one. These are two transactions.");
    if (bank.accountId !== kept.accountId || bank.amount !== kept.amount) {
      throw invalid("amounts_differ", "The same transaction has one amount, in one account. These differ.");
    }
    const after: s.Transaction = {
      ...kept,
      ...bankData(kept, {
        date: bank.date,
        amount: bank.amount,
        description: bank.payeeRaw ?? "",
        pending: bank.status === "pending",
        providerTxnId: bank.externalId,
      }),
      connectionAccountId: bank.connectionAccountId,
      pendingExternalId: bank.pendingExternalId,
      // Same account and amount, so what was reconciled still is.
      ...(bank.cleared === "reconciled" ? { cleared: "reconciled" as const } : {}),
      updatedAt: now,
    };
    const month = monthOf(after.date);
    const shared = await itemsOnTransactionsRead(db, eq(s.transactionLines.transactionId, bank.id));
    const lines = await db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, kept.id));
    const payee = kept.payeeId
      ? await db.query.payees.findFirst({ columns: { name: true }, where: eq(s.payees.id, kept.payeeId) })
      : undefined;
    return {
      value: { transactionId: kept.id },
      changes: [
        ...sharedChangesForDelete(itemsFrom(shared)),
        // Without the bank's ID, so what the bank says next reaches the one that stays.
        updated("transactions", bank, {
          ...bank,
          externalId: null,
          pendingExternalId: null,
          connectionAccountId: null,
          deletedAt: now,
          updatedAt: now,
        }),
        updated("transactions", kept, after),
        ...lines
          .filter((l) => l.month !== month)
          .map((l) => updated("transaction_lines", l, { ...l, month, updatedAt: now })),
      ],
      action: "transaction.join",
      summary: `Matched the bank's ${formatMoney(cents(bank.amount), plan.currency)} on ${dayLabel(bank.date, today)} with ${label(payee?.name ?? null, kept, today)}`,
    };
  });
}

/** Dismisses the note about pending transactions the bank removed. */
export function dismissVanished(ctx: WriteContext, transactionIds: string[]) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const rows = await rowsIn([...new Set(transactionIds)], (part) =>
      db
        .select()
        .from(s.transactions)
        .where(
          and(
            eq(s.transactions.planId, plan.id),
            inArray(s.transactions.id, part),
            isNotNull(s.transactions.vanishedAt),
          ),
        ),
    );
    if (rows.length === 0) throw conflict("already_dismissed", "This note is already dismissed.");
    return {
      value: { dismissed: rows.map((r) => r.id) },
      changes: rows.map((r) => updated("transactions", r, { ...r, vanishedAt: null, updatedAt: now })),
      action: "transaction.dismiss_vanished",
      summary:
        rows.length === 1
          ? `Dismissed the note about a removed pending transaction of ${formatMoney(cents(rows[0]!.amount), plan.currency)}`
          : `Dismissed the note about ${rows.length} removed pending transactions`,
    };
  });
}

/** Dismisses the note about approved transactions whose amount the bank changed. */
export function dismissChanged(ctx: WriteContext, transactionIds: string[]) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const rows = await rowsIn([...new Set(transactionIds)], (part) =>
      db
        .select()
        .from(s.transactions)
        .where(
          and(
            eq(s.transactions.planId, plan.id),
            inArray(s.transactions.id, part),
            isNotNull(s.transactions.approvedAmount),
            isNull(s.transactions.deletedAt),
          ),
        ),
    );
    if (rows.length === 0) throw conflict("already_dismissed", "This note is already dismissed.");
    const [first] = rows;
    const money = (amount: number) => formatMoney(cents(amount), plan.currency);
    return {
      value: { dismissed: rows.map((r) => r.id) },
      changes: rows.map((r) => updated("transactions", r, { ...r, approvedAmount: null, updatedAt: now })),
      action: "transaction.dismiss_changed",
      summary:
        rows.length === 1
          ? `Dismissed the note about an amount the bank changed from ${money(first!.approvedAmount!)} to ${money(first!.amount)}`
          : `Dismissed the note about ${rows.length} amounts the bank changed`,
    };
  });
}
