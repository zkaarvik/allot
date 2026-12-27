/**
 * Transactions entered by hand: ordinary ones (one line, or several for a split) and transfers.
 * A transaction's lines always add up to its amount (technical design §7).
 */
import { eq } from "drizzle-orm";
import { type Cents, cents, formatMoney, negate } from "../../domain/money";
import { monthOf } from "../../domain/months";
import { plural } from "../../domain/words";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { created, deleted, type RowChange, updated } from "./changes";
import { invalid } from "./errors";
import { mergeFields } from "./meanwhile";
import { accountInPlan, categoriesInPlan, categoryNotFound, payeeNamed, stamp, transactionInPlan } from "./lookups";
import { rememberPayee } from "./payeeNames";
import { refuseSettlementChange, sharedChangesForDelete, sharedItemsForNew, sharedLineChanges } from "./sharedItems";
import { newId, runWrite, type WriteContext, type WriteScope } from "./write";

export interface LineInput {
  /** The line being changed, when editing; a line without one is new. */
  id?: string | undefined;
  /** Null when the line needs a category. */
  categoryId: string | null;
  amount: Cents;
  memo?: string | null;
}

export interface TransactionInput {
  accountId: string;
  /** `YYYY-MM-DD`. */
  date: string;
  payee?: string | null;
  memo?: string | null;
  cleared?: "uncleared" | "cleared";
  /** One line for an ordinary transaction; several for a split. */
  lines: LineInput[];
}

export function requireDate(date: string) {
  try {
    monthOf(date);
  } catch {
    throw invalid("date_invalid", `A date must look like 2026-12-13, not "${date}".`);
  }
}

export async function usableAccount(db: Db, planId: string, accountId: string) {
  const account = await accountInPlan(db, planId, accountId);
  if (account.closed)
    throw invalid(
      "account_closed",
      `${account.name} is closed. Reopen ${account.name} to add or change its transactions.`,
    );
  return account;
}

export async function checkLines(db: Db, planId: string, account: s.Account, lines: LineInput[]) {
  if (lines.length === 0) throw invalid("lines_required", "A transaction needs at least one line.");
  const found = await categoriesInPlan(
    db,
    planId,
    lines.flatMap((l) => l.categoryId ?? []),
  );
  for (const line of lines) {
    if (!Number.isSafeInteger(line.amount)) throw invalid("amount_invalid", "Amounts must be whole cents.");
    if (line.categoryId === null) continue;
    if (!account.onBudget)
      throw invalid(
        "tracking_category",
        `${account.name} is a tracking account, so its transactions don't have categories.`,
      );
    if (!found.has(line.categoryId)) throw categoryNotFound();
  }
}

type NewTransaction = Partial<s.Transaction> & Pick<s.Transaction, "accountId" | "date" | "amount">;

export function newTransaction(
  scope: Pick<WriteScope, "now"> & { plan: { id: string }; user: { id: string } | null },
  fields: NewTransaction,
): s.Transaction {
  return {
    id: newId(scope.now),
    planId: scope.plan.id,
    payeeId: null,
    payeeRaw: null,
    memo: null,
    status: "posted",
    cleared: "uncleared",
    needsReview: false,
    transferTransactionId: null,
    scheduledId: null,
    source: "manual",
    externalId: null,
    pendingExternalId: null,
    connectionAccountId: null,
    vanishedAt: null,
    deletedAt: null,
    createdBy: scope.user?.id ?? null,
    ...stamp(scope.now),
    ...fields,
  };
}

export function lineRows(
  scope: Pick<WriteScope, "now"> & { plan: { id: string } },
  transaction: s.Transaction,
  lines: LineInput[],
): s.TransactionLine[] {
  return lines.map((line) => ({
    id: newId(scope.now),
    transactionId: transaction.id,
    planId: scope.plan.id,
    categoryId: line.categoryId,
    amount: line.amount,
    memo: line.memo?.trim() || null,
    month: monthOf(transaction.date),
    ...stamp(scope.now),
  }));
}

const total = (lines: LineInput[]) => cents(lines.reduce((sum, l) => sum + l.amount, 0));

function describe(verb: string, amount: Cents, payee: string | null, account: s.Account, currency: string) {
  return `${verb} ${formatMoney(amount, currency)}${payee ? ` at ${payee}` : ""} in ${account.name}`;
}

/**
 * Whether a transaction is still reconciled after a change (D20). Its amount and account are what was
 * compared with the bank, so changing either makes it only cleared; anything else keeps the mark.
 */
function clearedAfter(
  before: s.Transaction,
  next: { accountId: string; amount: number; cleared?: TransactionInput["cleared"] },
): s.Transaction["cleared"] {
  if (before.cleared !== "reconciled" || next.cleared === "uncleared") return next.cleared ?? before.cleared;
  return before.accountId === next.accountId && before.amount === next.amount ? "reconciled" : "cleared";
}

/** Adds a transaction; `shared` marks it To share in the same write, so one Undo takes both back. */
export function createTransaction(ctx: WriteContext, input: TransactionInput & { shared?: boolean | undefined }) {
  return runWrite(ctx, async (scope) => {
    const { db, plan, now } = scope;
    requireDate(input.date);
    const account = await usableAccount(db, plan.id, input.accountId);
    await checkLines(db, plan.id, account, input.lines);
    const payee = await payeeNamed(db, plan.id, input.payee, now);
    const transaction = newTransaction(scope, {
      accountId: account.id,
      date: input.date,
      amount: total(input.lines),
      payeeId: payee.payeeId,
      memo: input.memo?.trim() || null,
      cleared: input.cleared ?? "uncleared",
    });
    const lines = lineRows(scope, transaction, input.lines);
    const description = input.payee?.trim() || transaction.memo || "";
    const changes: RowChange[] = [
      ...payee.changes,
      created("transactions", transaction),
      ...lines.map((l) => created("transaction_lines", l)),
      ...(input.shared ? await sharedItemsForNew(db, plan, account, transaction, lines, description, now) : []),
    ];
    return {
      value: transaction,
      changes,
      action: "transaction.create",
      summary: `${describe("Added", cents(transaction.amount), input.payee?.trim() || null, account, scope.plan.currency)}${input.shared ? ", shared" : ""}`,
    };
  });
}

async function payeeName(db: Db, payeeId: string | null) {
  if (!payeeId) return null;
  return (await db.query.payees.findFirst({ where: eq(s.payees.id, payeeId) }))?.name ?? null;
}

/**
 * Pairs a transaction's lines with the edited ones, so a kept line keeps its id (and its shared item).
 * Lines sent with an id match it; when none has an id, lines match by position.
 */
export function matchLines(current: s.TransactionLine[], lines: LineInput[]) {
  const byId = lines.some((l) => l.id);
  const kept: { before: s.TransactionLine; input: LineInput }[] = [];
  const added: LineInput[] = [];
  const used = new Set<string>();
  lines.forEach((line, i) => {
    const match = byId ? current.find((c) => c.id === line.id && !used.has(c.id)) : current[i];
    if (match) {
      used.add(match.id);
      kept.push({ before: match, input: line });
    } else {
      added.push(line);
    }
  });
  return { kept, added, removed: current.filter((c) => !used.has(c.id)) };
}

async function currentLines(db: Db, transactionId: string) {
  return db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, transactionId));
}

/** What saving a transaction's edited lines does to the ones it has: those kept, those removed, and the rows that change. */
function editedLines(scope: WriteScope, current: s.TransactionLine[], after: s.Transaction, lines: LineInput[]) {
  const { kept, added, removed } = matchLines(current, lines);
  const keptRows = kept.map(({ before, input }) => ({
    before,
    after: {
      ...before,
      categoryId: input.categoryId,
      amount: input.amount,
      memo: input.memo?.trim() || null,
      month: monthOf(after.date),
      updatedAt: scope.now,
    },
  }));
  const changes: RowChange[] = [
    ...keptRows.map((k) => updated("transaction_lines", k.before, k.after)),
    ...removed.map((l) => deleted("transaction_lines", l)),
    ...lineRows(scope, after, added).map((l) => created("transaction_lines", l)),
  ];
  return { keptRows, removed, changes };
}

const memoOf = (memo: string | null | undefined) => memo?.trim() || null;

/** Whether two sets of lines say the same. A form without line memos, as for one line, says nothing about them. */
function sameLines(a: readonly LineInput[], b: readonly LineInput[]) {
  return (
    a.length === b.length &&
    a.every((line) => {
      const other = b.find((l) => l.id === line.id);
      return (
        line.id !== undefined &&
        other !== undefined &&
        other.categoryId === line.categoryId &&
        other.amount === line.amount &&
        (line.memo === undefined || other.memo === undefined || memoOf(line.memo) === memoOf(other.memo))
      );
    })
  );
}

/** The form's changes since it was opened, on top of the transaction as it is now. */
async function mergeTransaction(
  db: Db,
  before: s.Transaction,
  current: s.TransactionLine[],
  opened: TransactionInput,
  form: TransactionInput,
): Promise<TransactionInput> {
  const { field, refuseClashes } = mergeFields();
  const payee = await payeeName(db, before.payeeId);
  const [openedLine, line, formLine] = [opened.lines[0], current[0], form.lines[0]];
  const oneLine =
    openedLine && line && formLine && [opened.lines, current, form.lines].every((lines) => lines.length === 1);
  const merged: TransactionInput = {
    accountId: field("account", opened.accountId, before.accountId, form.accountId),
    date: field("date", opened.date, before.date, form.date),
    payee: field("payee", memoOf(opened.payee), memoOf(payee), memoOf(form.payee)),
    memo: field("memo", memoOf(opened.memo), memoOf(before.memo), memoOf(form.memo)),
    // Left out when the form didn't change it, which keeps the mark a reconciled one has.
    cleared: form.cleared === opened.cleared ? undefined : form.cleared,
    lines:
      oneLine && openedLine.id === line.id && formLine.id === line.id
        ? [
            {
              id: line.id,
              categoryId: field("category", openedLine.categoryId, line.categoryId, formLine.categoryId),
              amount: field("amount", openedLine.amount, cents(line.amount), formLine.amount),
              memo: formLine.memo === undefined ? line.memo : formLine.memo,
            },
          ]
        : // A split's lines have to add up, so they're kept or replaced together.
          field<LineInput[]>(
            opened.lines.length > 1 || current.length > 1 ? "split" : "category or amount",
            opened.lines,
            current.map((l) => ({ ...l, amount: cents(l.amount) })),
            form.lines,
            sameLines,
          ),
  };
  refuseClashes("transaction");
  return merged;
}

/**
 * Changes a transaction's details and lines. Transfers are changed with `updateTransfer`. With `opened`, what
 * the form held when it was opened, only what differs from it is changed; without it, everything is replaced.
 */
export function updateTransaction(
  ctx: WriteContext,
  transactionId: string,
  form: TransactionInput & { opened?: TransactionInput | undefined },
) {
  return runWrite(ctx, async (scope) => {
    const { db, plan, now } = scope;
    const before = await transactionInPlan(db, plan.id, transactionId);
    if (before.transferTransactionId)
      throw invalid("is_transfer", "This transaction is one side of a transfer. Change the transfer instead.");
    const current = await currentLines(db, before.id);
    const input = form.opened ? await mergeTransaction(db, before, current, form.opened, form) : form;
    requireDate(input.date);
    const account = await usableAccount(db, plan.id, input.accountId);
    await checkLines(db, plan.id, account, input.lines);
    const amount = total(input.lines);
    if (amount !== before.amount) await refuseSettlementChange(db, [before], "its amount can't change", amount);
    const payee = await payeeNamed(db, plan.id, input.payee, now);
    const after: s.Transaction = {
      ...before,
      accountId: account.id,
      date: input.date,
      amount,
      payeeId: payee.payeeId,
      memo: input.memo?.trim() || null,
      cleared: clearedAfter(before, { accountId: account.id, amount, cleared: input.cleared }),
      updatedAt: now,
    };
    const lines = editedLines(scope, current, after, input.lines);
    const description = input.payee?.trim() || after.memo || "";
    const renamed = await rememberPayee(db, before, { id: payee.payeeId, name: description }, now);
    const changes: RowChange[] = [
      ...payee.changes,
      updated("transactions", before, after),
      // Shared items first: one on a removed line goes before the line does.
      ...(await sharedLineChanges(db, { date: after.date, description }, lines.keptRows, lines.removed, now)),
      ...lines.changes,
      ...renamed.changes,
    ];
    return {
      value: after,
      changes,
      action: "transaction.update",
      summary: `${describe("Changed", cents(after.amount), input.payee?.trim() || null, account, scope.plan.currency)}${renamed.others > 0 ? `, and the payee of ${plural(renamed.others, "other", "others")} to approve` : ""}`,
    };
  });
}

/** Deletes a transaction (and the other side, for a transfer). It stays in the database, marked deleted. */
export function deleteTransaction(ctx: WriteContext, transactionId: string) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const before = await transactionInPlan(db, plan.id, transactionId);
    const name = await payeeName(db, before.payeeId);
    const rows = [before];
    if (before.transferTransactionId) {
      const other = await transactionInPlan(db, plan.id, before.transferTransactionId);
      rows.push(other);
    }
    await refuseSettlementChange(db, rows, "it can't be deleted");
    const account = await accountInPlan(db, plan.id, before.accountId);
    return {
      value: null,
      changes: [
        ...(await sharedChangesForDelete(
          db,
          rows.map((r) => r.id),
        )),
        ...rows.map((row) => updated("transactions", row, { ...row, deletedAt: now, updatedAt: now })),
      ],
      action: "transaction.delete",
      summary: before.transferTransactionId
        ? `Deleted a transfer of ${formatMoney(cents(Math.abs(before.amount)), plan.currency)} in ${account.name}`
        : describe("Deleted", cents(before.amount), name, account, plan.currency),
    };
  });
}

export interface TransferInput {
  fromAccountId: string;
  toAccountId: string;
  /** The amount moved, above $0.00. */
  amount: Cents;
  date: string;
  memo?: string | null;
  /**
   * Required when exactly one side is a budget account: moving money to or from a tracking account is
   * spending (or a refund) in a category (product plan §4.5). Must be null otherwise.
   */
  categoryId?: string | null | undefined;
  /** Instead of `categoryId`, the budget side's lines when it's split across categories. They add up to that side's amount. */
  lines?: LineInput[] | undefined;
}

export async function transferSides(db: Db, plan: Pick<s.Plan, "id" | "currency">, input: TransferInput) {
  const planId = plan.id;
  if (input.amount <= 0)
    throw invalid("amount_positive", `Transfer an amount above ${formatMoney(cents(0), plan.currency)}.`);
  if (input.fromAccountId === input.toAccountId) throw invalid("same_account", "Choose two different accounts.");
  requireDate(input.date);
  const from = await usableAccount(db, planId, input.fromAccountId);
  const to = await usableAccount(db, planId, input.toAccountId);
  const crossesBudget = from.onBudget !== to.onBudget;
  const plain = (amount: Cents): LineInput[] => [{ categoryId: null, amount }];
  const budgetAmount = from.onBudget ? negate(input.amount) : input.amount;
  const lines = input.lines ?? [{ categoryId: input.categoryId ?? null, amount: budgetAmount }];
  if (crossesBudget && lines.some((l) => l.categoryId === null)) {
    const tracking = from.onBudget ? to : from;
    throw invalid(
      "category_required",
      `Moving money to or from ${tracking.name} counts in the plan, so choose a category.`,
    );
  }
  if (!crossesBudget && lines.some((l) => l.categoryId !== null)) {
    throw invalid(
      "category_not_allowed",
      `A transfer from ${from.name} to ${to.name} doesn't change the plan, so it has no category.`,
    );
  }
  if (crossesBudget) {
    await checkLines(db, planId, from.onBudget ? from : to, lines);
    if (total(lines) !== budgetAmount)
      throw invalid("lines_total", "A split transfer's lines must add up to the amount transferred.");
  }
  // The categories go on the budget side only.
  return {
    from,
    to,
    fromLines: crossesBudget && from.onBudget ? lines : plain(negate(input.amount)),
    toLines: crossesBudget && to.onBudget ? lines : plain(input.amount),
  };
}

export function createTransfer(ctx: WriteContext, input: TransferInput) {
  return runWrite(ctx, async (scope) => {
    const { db, plan } = scope;
    const sides = await transferSides(db, plan, input);
    const memo = input.memo?.trim() || null;
    const out = newTransaction(scope, {
      accountId: sides.from.id,
      date: input.date,
      amount: negate(input.amount),
      memo,
    });
    const into = newTransaction(scope, { accountId: sides.to.id, date: input.date, amount: input.amount, memo });
    out.transferTransactionId = into.id;
    into.transferTransactionId = out.id;
    const changes: RowChange[] = [
      created("transactions", out),
      created("transactions", into),
      ...lineRows(scope, out, sides.fromLines).map((l) => created("transaction_lines", l)),
      ...lineRows(scope, into, sides.toLines).map((l) => created("transaction_lines", l)),
    ];
    return {
      value: { from: out, to: into },
      changes,
      action: "transfer.create",
      summary: `Transferred ${formatMoney(input.amount, plan.currency)} from ${sides.from.name} to ${sides.to.name}`,
    };
  });
}

type TransferChange = Omit<TransferInput, "fromAccountId" | "toAccountId">;

/** What a transfer moves: its amount, and its category or split. */
type Moved = Pick<TransferChange, "amount" | "categoryId" | "lines">;

function sameMoved(a: Moved, b: Moved) {
  if (a.amount !== b.amount) return false;
  if (a.lines && b.lines) return sameLines(a.lines, b.lines);
  return !a.lines && !b.lines && (a.categoryId ?? null) === (b.categoryId ?? null);
}

/** `mergeTransaction` for a transfer, whose `one` side is the one the form was opened on. */
function mergeTransfer(
  one: s.Transaction,
  sides: s.TransactionLine[][],
  opened: TransferChange,
  form: TransferChange,
): TransferChange {
  const { field, refuseClashes } = mergeFields();
  const amount = cents(Math.abs(one.amount));
  // The category or split is on the budget side only.
  const split = sides.find((lines) => lines.length > 1);
  const category = sides.flat().find((l) => l.categoryId !== null)?.categoryId ?? null;
  const moved: Moved =
    opened.lines || split || form.lines
      ? // A split's lines have to add up to the amount, so they're kept or replaced together with it.
        field<Moved>(
          "split",
          opened,
          split
            ? { amount, lines: split.map((l) => ({ ...l, amount: cents(l.amount) })) }
            : { amount, categoryId: category },
          form,
          sameMoved,
        )
      : {
          amount: field("amount", opened.amount, amount, form.amount),
          categoryId: field("category", opened.categoryId ?? null, category, form.categoryId ?? null),
        };
  const merged = {
    amount: moved.amount,
    categoryId: moved.categoryId,
    lines: moved.lines,
    date: field("date", opened.date, one.date, form.date),
    memo: field("memo", memoOf(opened.memo), memoOf(one.memo), memoOf(form.memo)),
  };
  refuseClashes("transfer");
  return merged;
}

/**
 * Changes a transfer's amount, date, memo, or category or split. Its accounts are fixed; delete it to change them.
 * `opened` is as for `updateTransaction`.
 */
export function updateTransfer(
  ctx: WriteContext,
  transactionId: string,
  form: TransferChange & { opened?: TransferChange | undefined },
) {
  return runWrite(ctx, async (scope) => {
    const { db, plan, now } = scope;
    const one = await transactionInPlan(db, plan.id, transactionId);
    if (!one.transferTransactionId) throw invalid("not_transfer", "This transaction isn't a transfer.");
    const other = await transactionInPlan(db, plan.id, one.transferTransactionId);
    const [outBefore, intoBefore] = one.amount < 0 ? [one, other] : [other, one];
    const outLines = await currentLines(db, outBefore.id);
    const intoLines = await currentLines(db, intoBefore.id);
    const input = form.opened ? mergeTransfer(one, [outLines, intoLines], form.opened, form) : form;
    const sides = await transferSides(db, plan, {
      fromAccountId: outBefore.accountId,
      toAccountId: intoBefore.accountId,
      amount: input.amount,
      date: input.date,
      categoryId: input.categoryId,
      lines: input.lines,
    });
    const memo = input.memo?.trim() || null;
    const outAfter: s.Transaction = {
      ...outBefore,
      amount: negate(input.amount),
      date: input.date,
      memo,
      cleared: clearedAfter(outBefore, { accountId: outBefore.accountId, amount: negate(input.amount) }),
      updatedAt: now,
    };
    const intoAfter: s.Transaction = {
      ...intoBefore,
      amount: input.amount,
      date: input.date,
      memo,
      cleared: clearedAfter(intoBefore, { accountId: intoBefore.accountId, amount: input.amount }),
      updatedAt: now,
    };
    const changes: RowChange[] = [
      updated("transactions", outBefore, outAfter),
      updated("transactions", intoBefore, intoAfter),
      ...editedLines(scope, outLines, outAfter, sides.fromLines).changes,
      ...editedLines(scope, intoLines, intoAfter, sides.toLines).changes,
    ];
    return {
      value: { from: outAfter, to: intoAfter },
      changes,
      action: "transfer.update",
      summary: `Changed a transfer of ${formatMoney(input.amount, plan.currency)} from ${sides.from.name} to ${sides.to.name}`,
    };
  });
}

/**
 * Marks one transaction cleared or not cleared. For a transfer this changes one side only: each
 * account's bank clears its own side. A reconciled one is already cleared, so only "not cleared" changes it.
 */
export function setCleared(ctx: WriteContext, transactionId: string, cleared: boolean) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const before = await transactionInPlan(db, plan.id, transactionId);
    const name = await payeeName(db, before.payeeId);
    const after: s.Transaction = {
      ...before,
      cleared: !cleared ? "uncleared" : before.cleared === "reconciled" ? "reconciled" : "cleared",
      updatedAt: now,
    };
    const account = await accountInPlan(db, plan.id, before.accountId);
    const what = before.transferTransactionId
      ? `a transfer of ${formatMoney(cents(Math.abs(before.amount)), plan.currency)}`
      : `${formatMoney(cents(before.amount), plan.currency)}${name ? ` at ${name}` : ""}`;
    return {
      value: after,
      changes: before.cleared === after.cleared ? [] : [updated("transactions", before, after)],
      action: "transaction.cleared",
      summary: `Marked ${what} in ${account.name} as ${cleared ? "cleared" : "not cleared"}`,
    };
  });
}
