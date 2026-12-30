/**
 * Transactions entered by hand: ordinary ones (one line, or several for a split) and transfers.
 * A transaction's lines always add up to its amount (technical design §7).
 */
import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { type Cents, cents, formatMoney, negate } from "../../domain/money";
import { monthOf } from "../../domain/months";
import { describeChange } from "../../domain/transactionChange";
import { plural } from "../../domain/words";
import * as s from "../../db/schema";
import { checked } from "../chunks";
import type { Db } from "../env";
import { type Found, together } from "../together";
import { created, deleted, type RowChange, updated } from "./changes";
import { invalid } from "./errors";
import { mergeFields } from "./meanwhile";
import {
  accountFrom,
  accountRead,
  categoriesRead,
  categoryNotFound,
  payeeFrom,
  payeeRead,
  stamp,
  transactionFrom,
  transactionRead,
} from "./lookups";
import { rememberPayee, rememberPayeeReads } from "./payeeNames";
import {
  itemsFrom,
  itemsOnTransactionsRead,
  matchesFrom,
  matchesRead,
  refuseSettled,
  refuseSettlementChange,
  refuseSharedMove,
  settledRead,
  shareContextFrom,
  shareContextReads,
  sharedChangesForDelete,
  sharedItemsForNew,
  sharedLineChanges,
} from "./sharedItems";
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

/** Refuses when any of these accounts is closed, naming it. */
export function refuseClosed(accounts: Iterable<Pick<s.Account, "name" | "closed">>) {
  for (const { name, closed } of accounts)
    if (closed) throw invalid("account_closed", `${name} is closed. Reopen ${name} to add or change its transactions.`);
}

/** Refuses changes that would leave a closed account with another balance, given the accounts they could be in. */
export function refuseClosedBalances(
  accounts: readonly Pick<s.Account, "id" | "name" | "closed">[],
  changes: readonly RowChange[],
) {
  const moved = new Map<string, number>();
  const count = (row: s.Transaction | null, sign: 1 | -1) => {
    if (row && row.deletedAt === null) moved.set(row.accountId, (moved.get(row.accountId) ?? 0) + sign * row.amount);
  };
  for (const change of changes) {
    if (change.table !== "transactions") continue;
    count(change.before, -1);
    count(change.after, 1);
  }
  refuseClosed(accounts.filter((a) => (moved.get(a.id) ?? 0) !== 0));
}

/** The account `accountRead` found, if its transactions can be added or changed. */
export function usable(found: s.Account[]) {
  const account = accountFrom(found);
  refuseClosed([account]);
  return account;
}

export const usableAccount = async (db: Db, planId: string, accountId: string) =>
  usable(await accountRead(db, planId, accountId));

/** Finds the lines' categories, for `checkLines`. */
export const lineCategoriesRead = (db: Db, planId: string, lines: readonly LineInput[]) =>
  categoriesRead(
    db,
    planId,
    lines.flatMap((l) => l.categoryId ?? []),
  );

export function checkLines(account: s.Account, lines: LineInput[], categories: { id: string }[]) {
  if (lines.length === 0) throw invalid("lines_required", "A transaction needs at least one line.");
  const found = new Set(categories.map((c) => c.id));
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

/** "−$9.00 at Corner shop in Chequing". */
const nameOf = (amount: Cents, payee: string | null, account: s.Account, currency: string) =>
  `${formatMoney(amount, currency)}${payee ? ` at ${payee}` : ""} in ${account.name}`;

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

/** What a transaction's fields name: its account, its lines' categories and its payee. */
const inputReads = (db: Db, planId: string, input: TransactionInput) => ({
  account: accountRead(db, planId, input.accountId),
  chosen: lineCategoriesRead(db, planId, input.lines),
  payee: payeeRead(db, planId, input.payee),
});

/** Adds a transaction; `shared` marks it To share in the same write, so one Undo takes both back. */
export function createTransaction(ctx: WriteContext, input: TransactionInput & { shared?: boolean | undefined }) {
  const reads = {
    ...inputReads(ctx.db, ctx.planId, input),
    ...(input.shared ? shareContextReads(ctx.db, ctx.planId) : { pairs: null, mappings: null }),
  };
  const build = async (scope: WriteScope<typeof reads>) => {
    const { plan, now, found } = scope;
    requireDate(input.date);
    const account = usable(found.account);
    checkLines(account, input.lines, found.chosen);
    const payee = payeeFrom(found.payee, plan.id, input.payee, now);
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
      ...(input.shared
        ? sharedItemsForNew(shareContextFrom(found, plan.id), plan, account, transaction, lines, description, now)
        : []),
    ];
    return {
      value: transaction,
      changes,
      action: "transaction.create",
      summary: `Added ${nameOf(cents(transaction.amount), input.payee?.trim() || null, account, scope.plan.currency)}${input.shared ? ", shared" : ""}`,
    };
  };
  return runWrite(ctx, build, reads);
}

/** Finds the payee a stored transaction has, read along with it. */
const payeeOfRead = (db: Db, transactionId: string) =>
  db
    .select({ name: s.payees.name })
    .from(s.payees)
    .where(
      inArray(
        s.payees.id,
        db.select({ id: s.transactions.payeeId }).from(s.transactions).where(eq(s.transactions.id, transactionId)),
      ),
    );

/** Finds the account a stored transaction is in, read along with it. */
const accountOfRead = (db: Db, planId: string, transactionId: string) =>
  db
    .select()
    .from(s.accounts)
    .where(
      and(
        inArray(
          s.accounts.id,
          db.select({ id: s.transactions.accountId }).from(s.transactions).where(eq(s.transactions.id, transactionId)),
        ),
        eq(s.accounts.planId, planId),
      ),
    );

/** Whether a column is this transaction, or the other side of the transfer it's part of. */
const eitherSide = (column: SQLiteColumn, transactionId: string): SQL =>
  sql`${column} IN (SELECT ${transactionId} UNION ALL SELECT transfer_transaction_id FROM transactions WHERE id = ${transactionId})`;

/** Finds a transaction of the plan and, for a transfer, its other side, for `sidesFrom`. */
const sidesRead = (db: Db, planId: string, transactionId: string) =>
  db
    .select()
    .from(s.transactions)
    .where(
      and(
        eitherSide(s.transactions.id, transactionId),
        checked(s.transactions.planId, planId),
        isNull(s.transactions.deletedAt),
      ),
    );

/** Finds the account a stored transaction is in and, for a transfer, its other side's. */
const sideAccountsRead = (db: Db, planId: string, transactionId: string) =>
  db
    .select()
    .from(s.accounts)
    .where(
      and(
        inArray(
          s.accounts.id,
          db
            .select({ id: s.transactions.accountId })
            .from(s.transactions)
            .where(eitherSide(s.transactions.id, transactionId)),
        ),
        eq(s.accounts.planId, planId),
      ),
    );

/** The transaction asked for, and its transfer's other side: null when it isn't a transfer. */
function sidesFrom(found: s.Transaction[], transactionId: string) {
  const one = transactionFrom(found.filter((t) => t.id === transactionId));
  const otherId = one.transferTransactionId;
  return { one, other: otherId === null ? null : transactionFrom(found.filter((t) => t.id === otherId)) };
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

/** What saving a transaction's edited lines does to the ones it has: those kept, those removed, all of them as saved, and the rows that change. */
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
  const addedRows = lineRows(scope, after, added);
  const changes: RowChange[] = [
    ...keptRows.map((k) => updated("transaction_lines", k.before, k.after)),
    ...removed.map((l) => deleted("transaction_lines", l)),
    ...addedRows.map((l) => created("transaction_lines", l)),
  ];
  return { keptRows, removed, rows: [...keptRows.map((k) => k.after), ...addedRows], changes };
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
function mergeTransaction(
  before: s.Transaction,
  payee: string | null,
  current: s.TransactionLine[],
  opened: TransactionInput,
  form: TransactionInput,
): TransactionInput {
  const { field, refuseClashes } = mergeFields();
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
  const ofIt = eq(s.transactionLines.transactionId, transactionId);
  const reads = {
    transaction: transactionRead(ctx.db, ctx.planId, transactionId),
    payee: payeeOfRead(ctx.db, transactionId),
    lines: ctx.db.select().from(s.transactionLines).where(ofIt),
    items: itemsOnTransactionsRead(ctx.db, ofIt),
    matches: matchesRead(ctx.db, ctx.planId),
  };
  const build = async (scope: WriteScope<typeof reads>) => {
    const { db, plan, now, found } = scope;
    const before = transactionFrom(found.transaction);
    if (before.transferTransactionId)
      throw invalid("is_transfer", "This transaction is one side of a transfer. Change the transfer instead.");
    const current = found.lines;
    const input = form.opened
      ? mergeTransaction(before, found.payee[0]?.name ?? null, current, form.opened, form)
      : form;
    requireDate(input.date);
    // What it names is only known once it's merged with what's saved.
    const oldPayee = found.payee[0]?.name ?? null;
    const named = await together(db, {
      ...inputReads(db, plan.id, input),
      legs: settledRead(db, [before]),
      ...rememberPayeeReads(db, before, memoOf(input.payee) !== oldPayee),
    });
    const account = usable(named.account);
    checkLines(account, input.lines, named.chosen);
    const items = itemsFrom(found.items);
    refuseSharedMove(items, before.accountId, account);
    const amount = total(input.lines);
    if (amount !== before.amount) refuseSettled(named.legs, [before], "its amount can't change", amount);
    const payee = payeeFrom(named.payee, plan.id, input.payee, now);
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
    const renamed = await rememberPayee(db, before, { id: payee.payeeId, name: description }, named, now);
    const changes: RowChange[] = [
      ...payee.changes,
      updated("transactions", before, after),
      // Shared items first: one on a removed line goes before the line does.
      ...sharedLineChanges(
        items,
        { date: after.date, description },
        lines.keptRows,
        lines.removed,
        matchesFrom(found.matches),
        now,
      ),
      ...lines.changes,
      ...renamed.changes,
    ];
    const what = describeChange(
      { ...before, lines: current },
      { ...after, lines: lines.rows },
      nameOf(cents(after.amount), input.payee?.trim() || null, account, plan.currency),
    );
    return {
      value: after,
      changes,
      action: "transaction.update",
      summary: `${what}${renamed.others > 0 ? `, and the payee of ${plural(renamed.others, "other", "others")} to approve` : ""}`,
    };
  };
  return runWrite(ctx, build, reads);
}

/** Deletes a transaction (and the other side, for a transfer). It stays in the database, marked deleted. */
export function deleteTransaction(ctx: WriteContext, transactionId: string) {
  const reads = {
    sides: sidesRead(ctx.db, ctx.planId, transactionId),
    payee: payeeOfRead(ctx.db, transactionId),
    sideAccounts: sideAccountsRead(ctx.db, ctx.planId, transactionId),
    items: itemsOnTransactionsRead(ctx.db, eitherSide(s.transactionLines.transactionId, transactionId)),
  };
  const build = async ({ db, plan, now, found }: WriteScope<typeof reads>) => {
    const { one: before, other } = sidesFrom(found.sides, transactionId);
    const rows = other ? [before, other] : [before];
    refuseClosed(found.sideAccounts);
    // Another trip only for one from settling up.
    await refuseSettlementChange(db, rows, "it can't be deleted");
    const account = accountFrom(found.sideAccounts.filter((a) => a.id === before.accountId));
    return {
      value: null,
      changes: [
        ...sharedChangesForDelete(itemsFrom(found.items)),
        ...rows.map((row) => updated("transactions", row, { ...row, deletedAt: now, updatedAt: now })),
      ],
      action: "transaction.delete",
      summary: before.transferTransactionId
        ? `Deleted a transfer of ${formatMoney(cents(Math.abs(before.amount)), plan.currency)} in ${account.name}`
        : `Deleted ${nameOf(cents(before.amount), found.payee[0]?.name ?? null, account, plan.currency)}`,
    };
  };
  return runWrite(ctx, build, reads);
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

/** What a transfer's fields name: its accounts and its lines' categories. */
const transferReads = (db: Db, planId: string, input: TransferInput) => ({
  from: accountRead(db, planId, input.fromAccountId),
  to: accountRead(db, planId, input.toAccountId),
  chosen: categoriesRead(
    db,
    planId,
    (input.lines ?? [{ categoryId: input.categoryId }]).flatMap((l) => l.categoryId ?? []),
  ),
});

export const transferSides = async (db: Db, plan: Pick<s.Plan, "id" | "currency">, input: TransferInput) =>
  transferSidesFrom(await together(db, transferReads(db, plan.id, input)), plan, input);

/** A transfer's accounts and each side's lines, checked, given what `transferReads` found. */
function transferSidesFrom(
  found: Found<ReturnType<typeof transferReads>>,
  plan: Pick<s.Plan, "currency">,
  input: TransferInput,
) {
  if (input.amount <= 0)
    throw invalid("amount_positive", `Transfer an amount above ${formatMoney(cents(0), plan.currency)}.`);
  if (input.fromAccountId === input.toAccountId) throw invalid("same_account", "Choose two different accounts.");
  requireDate(input.date);
  const from = usable(found.from);
  const to = usable(found.to);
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
    checkLines(from.onBudget ? from : to, lines, found.chosen);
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
  const reads = transferReads(ctx.db, ctx.planId, input);
  const build = async (scope: WriteScope<typeof reads>) => {
    const { plan } = scope;
    const sides = transferSidesFrom(scope.found, plan, input);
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
  };
  return runWrite(ctx, build, reads);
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
  const reads = {
    sides: sidesRead(ctx.db, ctx.planId, transactionId),
    lines: ctx.db.select().from(s.transactionLines).where(eitherSide(s.transactionLines.transactionId, transactionId)),
  };
  const build = async (scope: WriteScope<typeof reads>) => {
    const { db, plan, now, found } = scope;
    const { one, other } = sidesFrom(found.sides, transactionId);
    if (!other) throw invalid("not_transfer", "This transaction isn't a transfer.");
    const [outBefore, intoBefore] = one.amount < 0 ? [one, other] : [other, one];
    const outLines = found.lines.filter((l) => l.transactionId === outBefore.id);
    const intoLines = found.lines.filter((l) => l.transactionId === intoBefore.id);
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
    const out = editedLines(scope, outLines, outAfter, sides.fromLines);
    const into = editedLines(scope, intoLines, intoAfter, sides.toLines);
    const changes: RowChange[] = [
      updated("transactions", outBefore, outAfter),
      updated("transactions", intoBefore, intoAfter),
      ...out.changes,
      ...into.changes,
    ];
    // The category or split is on the budget side only, and the rest is the same on both.
    const [was, is] = sides.from.onBudget
      ? [
          { ...outBefore, lines: outLines },
          { ...outAfter, lines: out.rows },
        ]
      : [
          { ...intoBefore, lines: intoLines },
          { ...intoAfter, lines: into.rows },
        ];
    return {
      value: { from: outAfter, to: intoAfter },
      changes,
      action: "transfer.update",
      summary: describeChange(
        was,
        is,
        `a transfer of ${formatMoney(input.amount, plan.currency)} from ${sides.from.name} to ${sides.to.name}`,
      ),
    };
  };
  return runWrite(ctx, build, reads);
}

/**
 * Marks one transaction cleared or not cleared. For a transfer this changes one side only: each
 * account's bank clears its own side. A reconciled one is already cleared, so only "not cleared" changes it, and not
 * when it was `shown` as only cleared: it was reconciled meanwhile, and whoever asked didn't mean to take that off.
 *
 * One that's already as asked is listed in the changes too, as it is: whoever asked saw it otherwise, so their register
 * has to read it again. Its `updatedAt` stays, since undoing a reconciliation finds what it marked by that.
 */
export function setCleared(
  ctx: WriteContext,
  transactionId: string,
  cleared: boolean,
  shown?: s.Transaction["cleared"],
) {
  const reads = {
    transaction: transactionRead(ctx.db, ctx.planId, transactionId),
    payee: payeeOfRead(ctx.db, transactionId),
    account: accountOfRead(ctx.db, ctx.planId, transactionId),
  };
  const build = async ({ plan, now, found }: WriteScope<typeof reads>) => {
    const before = transactionFrom(found.transaction);
    const name = found.payee[0]?.name ?? null;
    const reconciled = before.cleared === "reconciled";
    const reconciledSince = reconciled && !cleared && shown === "cleared";
    const mark = reconciledSince || (reconciled && cleared) ? "reconciled" : cleared ? "cleared" : "uncleared";
    const after: s.Transaction = mark === before.cleared ? before : { ...before, cleared: mark, updatedAt: now };
    const account = accountFrom(found.account);
    const what = before.transferTransactionId
      ? `a transfer of ${formatMoney(cents(Math.abs(before.amount)), plan.currency)}`
      : `${formatMoney(cents(before.amount), plan.currency)}${name ? ` at ${name}` : ""}`;
    return {
      value: after,
      changes: [updated("transactions", before, after)],
      action: "transaction.cleared",
      summary: reconciledSince
        ? `Left ${what} in ${account.name} as reconciled`
        : `Marked ${what} in ${account.name} as ${cleared ? "cleared" : "not cleared"}`,
    };
  };
  return runWrite(ctx, build, reads);
}
