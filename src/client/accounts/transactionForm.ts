/**
 * The add and edit dialog's state, kept apart from the dialog so the rules can be tested: a draft
 * made from a register row, and the draft checked and turned into the API's input.
 */
import { notAnAmount, parseAmount } from "../../domain/amountInput";
import { type Cents, type CurrencyCode, amountText as moneyText, cents, formatMoney } from "../../domain/money";
import type { ScheduleFrequency } from "../../domain/schedule";
import { isStartingBalance, STARTING_BALANCE } from "../../domain/words";
import type { AccountSummary } from "../lib/plan";
import type { RegisterTransaction, TransactionBody, TransferBody, TransferChange } from "../lib/register";
import type { ScheduleBody, ScheduledItem } from "../lib/scheduled";

export interface LineDraft {
  /** A stable key for the line's inputs while editing. */
  key: string;
  /** The saved line this is, when changing a transaction, so it keeps its id (and its shared item). */
  lineId?: string | undefined;
  categoryId: string | null;
  /** The typed amount, in the transaction's direction: "12.50" on an outflow is −$12.50. */
  amount: string;
  memo: string;
}

export interface TransactionDraft {
  kind: "transaction" | "transfer";
  /** The transaction being changed, or null for a new one. */
  id: string | null;
  /** The transaction's account; for a transfer, the account the money leaves. */
  accountId: string;
  /** For a transfer, the account the money goes to. */
  toAccountId: string;
  date: string;
  payee: string;
  direction: "outflow" | "inflow";
  /** The typed amount of a one-line transaction or a transfer, always above zero. */
  amount: string;
  categoryId: string | null;
  /** The saved line of a one-line transaction being changed. */
  lineId: string | null;
  /** Several lines, each with its own category and amount, instead of one. */
  split: boolean;
  lines: LineDraft[];
  memo: string;
  cleared: boolean;
  reconciled: boolean;
  /** How often it repeats. Anything but "never" makes it a scheduled transaction. */
  repeat: ScheduleFrequency;
  /** The scheduled transaction being changed. */
  scheduledId: string | null;
  /** The saved transaction or transfer as it was when it was opened, sent along so only what's changed is saved. */
  opened: { transaction?: TransactionBody; transfer?: TransferChange } | null;
}

let lineCount = 0;
export const lineKey = () => `line-${++lineCount}`;

export const blankLine = (): LineDraft => ({ key: lineKey(), categoryId: null, amount: "", memo: "" });

const amountText = (amount: number, currency: CurrencyCode) =>
  amount === 0 ? "" : moneyText(cents(Math.abs(amount)), currency);

export function newDraft(accountId: string, date: string): TransactionDraft {
  return {
    kind: "transaction",
    id: null,
    accountId,
    toAccountId: "",
    date,
    payee: "",
    direction: "outflow",
    amount: "",
    categoryId: null,
    lineId: null,
    split: false,
    lines: [blankLine(), blankLine()],
    memo: "",
    cleared: false,
    reconciled: false,
    repeat: "never",
    scheduledId: null,
    opened: null,
  };
}

/** Whether saving the draft schedules it: a new one that repeats or is dated after today, or a scheduled one being changed. */
export const isScheduled = (draft: TransactionDraft, today: string) =>
  draft.scheduledId !== null || (draft.id === null && (draft.repeat !== "never" || draft.date > today));

type DraftSource = Pick<
  RegisterTransaction,
  "id" | "accountId" | "date" | "amount" | "payee" | "memo" | "cleared" | "transferAccountId" | "transferLines"
> & {
  lines: readonly Pick<RegisterTransaction["lines"][number], "id" | "categoryId" | "amount" | "memo">[];
};

/** A draft holding a scheduled transaction, for changing it. */
export function draftFromScheduled(item: ScheduledItem, currency: CurrencyCode): TransactionDraft {
  const draft = draftFrom({ ...item, date: item.nextDate, cleared: "uncleared", transferLines: [] }, currency);
  return { ...draft, id: null, lineId: null, opened: null, scheduledId: item.id, repeat: item.frequency };
}

/** The API's input for scheduling what `buildDraft` made. */
export function scheduleBody(built: Extract<Built, { ok: true }>, frequency: ScheduleFrequency): ScheduleBody {
  if (built.kind === "transfer") {
    const { fromAccountId, toAccountId, amount, date, memo, categoryId, lines } = built.body;
    // A split's lines are the budget side's; a schedule has the side the money leaves.
    const sign = (lines?.reduce((sum, l) => sum + l.amount, 0) ?? 0) > 0 ? -1 : 1;
    return {
      accountId: fromAccountId,
      transferAccountId: toAccountId,
      frequency,
      date,
      memo,
      lines: lines?.map((l) => ({ categoryId: l.categoryId, amount: sign * l.amount, memo: l.memo })) ?? [
        { categoryId: categoryId ?? null, amount: -amount },
      ],
    };
  }
  const { accountId, date, payee, memo, lines } = built.body;
  return {
    accountId,
    frequency,
    date,
    payee,
    memo,
    lines: lines.map((l) => ({ categoryId: l.categoryId, amount: l.amount, memo: l.memo })),
  };
}

/** A split's lines and which way it goes, for a draft; null for what has one line. */
function splitFrom(
  lines: DraftSource["lines"],
  direction: TransactionDraft["direction"],
  currency: CurrencyCode,
): Pick<TransactionDraft, "split" | "direction" | "lines" | "categoryId"> | null {
  if (lines.length < 2) return null;
  const sign = direction === "outflow" ? -1 : 1;
  return {
    split: true,
    direction,
    categoryId: null,
    lines: lines.map((l) => ({
      key: lineKey(),
      lineId: l.id,
      categoryId: l.categoryId,
      amount: moneyText(cents(sign * l.amount), currency),
      memo: l.memo ?? "",
    })),
  };
}

/** The saved lines as the form sends them: only a split's have memos of their own. */
const openedLines = (lines: DraftSource["lines"]): TransactionBody["lines"] =>
  lines.map(({ id, categoryId, amount, memo }) => ({
    id,
    categoryId,
    amount,
    ...(lines.length > 1 ? { memo } : {}),
  }));

/** A draft holding a register row, for changing it. */
export function draftFrom(t: DraftSource, currency: CurrencyCode): TransactionDraft {
  const base = {
    ...newDraft(t.accountId, t.date),
    id: t.id,
    memo: t.memo ?? "",
    cleared: t.cleared !== "uncleared",
    reconciled: t.cleared === "reconciled",
  };
  if (t.transferAccountId) {
    const out = t.amount < 0;
    const categoryId = t.lines[0]?.categoryId ?? t.transferLines[0]?.categoryId ?? null;
    const split = [t.lines, t.transferLines].find((lines) => lines.length > 1);
    return {
      ...base,
      opened: {
        transfer: {
          amount: Math.abs(t.amount),
          date: t.date,
          memo: t.memo,
          ...(split ? { lines: openedLines(split) } : { categoryId }),
        },
      },
      kind: "transfer",
      accountId: out ? t.accountId : t.transferAccountId,
      toAccountId: out ? t.transferAccountId : t.accountId,
      amount: amountText(t.amount, currency),
      categoryId,
      // Split on its budget side, which is this one or the other, going the other way.
      ...(splitFrom(t.lines, out ? "outflow" : "inflow", currency) ??
        splitFrom(t.transferLines, out ? "inflow" : "outflow", currency)),
    };
  }
  const direction = t.amount > 0 ? "inflow" : "outflow";
  return {
    ...base,
    opened: {
      transaction: {
        accountId: t.accountId,
        date: t.date,
        payee: t.payee,
        memo: t.memo,
        cleared: t.cleared === "uncleared" ? "uncleared" : "cleared",
        lines: openedLines(t.lines),
      },
    },
    payee: t.payee ?? "",
    direction,
    amount: amountText(t.amount, currency),
    ...(splitFrom(t.lines, direction, currency) ?? {
      categoryId: t.lines[0]?.categoryId ?? null,
      lineId: t.lines[0]?.id ?? null,
    }),
  };
}

/**
 * Turns a one-line draft into a split. The amount already typed stays as the split's total, and the
 * category moves to the first line, so the next step is typing each line's amount.
 */
export function startSplit(draft: TransactionDraft): TransactionDraft {
  return {
    ...draft,
    split: true,
    lineId: null,
    lines: [
      { key: lineKey(), lineId: draft.lineId ?? undefined, categoryId: draft.categoryId, amount: "", memo: "" },
      blankLine(),
    ],
  };
}

/** Goes back to one category for the whole transaction: the first one chosen on a line. */
export function stopSplit(draft: TransactionDraft): TransactionDraft {
  return { ...draft, split: false, categoryId: draft.lines.find((l) => l.categoryId)?.categoryId ?? null };
}

/** A split's lines with something on them; the rest are left out when it's saved. */
export const filledLines = (draft: TransactionDraft) =>
  draft.lines.filter((l) => l.amount.trim() !== "" || l.categoryId !== null || l.memo.trim() !== "");

/** Whether a new one has something in it worth keeping: more than its kind, accounts and date, which are a tap to choose. */
export const hasTyped = (draft: TransactionDraft) =>
  [draft.amount, draft.payee, draft.memo].some((text) => text.trim() !== "") ||
  draft.categoryId !== null ||
  (draft.split && filledLines(draft).length > 0);

/** What a split's lines hold, to tell whether they changed. Lines with nothing on them don't count. */
const linesHeld = (draft: TransactionDraft) =>
  JSON.stringify(draft.split ? filledLines(draft).map((l) => [l.lineId, l.categoryId, l.amount, l.memo]) : null);

/** Whether two drafts are split alike. Starting a split with nothing typed yet isn't a change. */
export const splitAlike = (a: TransactionDraft, b: TransactionDraft) =>
  linesHeld(a) === linesHeld(b) || (a.split !== b.split && filledLines(a.split ? a : b).length === 0);

/** Whether a saved or scheduled one has changes since it was opened. */
export const hasChanged = (draft: TransactionDraft, opened: TransactionDraft) =>
  (
    [
      "accountId",
      "toAccountId",
      "date",
      "payee",
      "direction",
      "amount",
      "categoryId",
      "memo",
      "cleared",
      "repeat",
    ] as const
  ).some((field) => draft[field] !== opened[field]) || !splitAlike(draft, opened);

/** An example amount for messages: "12.50" for CAD, "1250" for JPY. */
const example = (amount: number, currency: CurrencyCode) => moneyText(cents(amount), currency);
const unreadable = (text: string, currency: CurrencyCode) =>
  `${notAnAmount(text, cents(0), currency)} Type one such as ${example(1250, currency)}.`;

/** The sum of a split's lines, in the transaction's direction, or null while a line's amount can't be read. */
export function linesTotal(draft: TransactionDraft, currency: CurrencyCode): Cents | null {
  let sum = 0;
  for (const line of draft.lines) {
    if (line.amount.trim() === "") continue;
    const amount = parseAmount(line.amount, cents(0), currency);
    if (amount === null) return null;
    sum += amount;
  }
  return cents(sum);
}

export type SplitCheck =
  | { kind: "unknown" }
  /** The lines match the total. */
  | { kind: "matches" }
  /** `amount` of the total isn't on a line yet. */
  | { kind: "left"; amount: Cents }
  /** The lines add up to `amount` more than the total. */
  | { kind: "over"; amount: Cents };

/** How a split's lines compare with its total, for the line under the split and for saving. */
export function checkSplit(draft: TransactionDraft, currency: CurrencyCode): SplitCheck {
  const total = draft.amount.trim() === "" ? null : parseAmount(draft.amount, cents(0), currency);
  const lines = linesTotal(draft, currency);
  if (total === null || lines === null) return { kind: "unknown" };
  const difference = Math.abs(total) - lines;
  if (difference === 0) return { kind: "matches" };
  return difference > 0 ? { kind: "left", amount: cents(difference) } : { kind: "over", amount: cents(-difference) };
}

/**
 * A transaction's amount for an inline field: "-84.17" for an outflow, "+2800.00" for an inflow. A transfer's
 * has no sign, because its accounts say which way the money goes.
 */
export function signedAmountText(draft: TransactionDraft): string {
  if (draft.amount === "" || draft.kind === "transfer") return draft.amount;
  return `${draft.direction === "outflow" ? "-" : "+"}${draft.amount}`;
}

/**
 * Reads an inline amount field. A leading "+" makes the transaction an inflow and a leading "-" an
 * outflow; with neither, the transaction keeps its direction, so typing "12.50" over a purchase
 * changes the amount and leaves it a purchase.
 */
export function withSignedAmount(draft: TransactionDraft, text: string): TransactionDraft {
  const trimmed = text.trim();
  const sign = /^[+\-−–]/.exec(trimmed)?.[0];
  const direction = sign === undefined ? draft.direction : sign === "+" ? "inflow" : "outflow";
  return { ...draft, direction, amount: sign === undefined ? trimmed : trimmed.slice(1).trim() };
}

/**
 * A split line's amount for an inline field. Without a sign it goes the way the transaction does, so only a
 * line that goes the other way has one: "+5.00" for a refund within a purchase.
 */
export function signedLineText(direction: TransactionDraft["direction"], amount: string): string {
  return amount.startsWith("-") && direction === "outflow" ? `+${amount.slice(1)}` : amount;
}

/** Reads a split line's inline amount field, whose sign says money in or out as the transaction's own does. */
export function lineAmountFrom(direction: TransactionDraft["direction"], text: string): string {
  const trimmed = text.trim();
  const sign = /^[+\-−–]/.exec(trimmed)?.[0];
  if (sign === undefined) return trimmed;
  const amount = trimmed.slice(1).trim();
  return (sign === "+" ? "inflow" : "outflow") === direction ? amount : `-${amount}`;
}

export type Built =
  | { ok: true; kind: "transaction"; body: TransactionBody }
  | { ok: true; kind: "transfer"; body: TransferBody }
  | { ok: false; problem: string };

type BuiltLines = { ok: true; lines: TransactionBody["lines"] } | { ok: false; problem: string };

/** A split's lines as the API takes them, `sign` being which way the transaction goes, or what to fix. */
function buildLines(draft: TransactionDraft, sign: 1 | -1, currency: CurrencyCode): BuiltLines {
  if (draft.amount.trim() === "") return { ok: false, problem: "Type the total." };
  const total = parseAmount(draft.amount, cents(0), currency);
  if (total === null) return { ok: false, problem: unreadable(draft.amount, currency) };
  const filled = filledLines(draft);
  if (filled.length === 0) return { ok: false, problem: "Type an amount on at least one line of the split." };
  if (filled.length > 50) return { ok: false, problem: "A split can have up to 50 lines." };
  const lines: TransactionBody["lines"] = [];
  let sum = 0;
  for (const [index, line] of filled.entries()) {
    if (line.amount.trim() === "") return { ok: false, problem: `Type an amount on line ${index + 1} of the split.` };
    const amount = parseAmount(line.amount, cents(0), currency);
    if (amount === null) return { ok: false, problem: unreadable(line.amount, currency) };
    sum += amount;
    lines.push({
      ...(line.lineId ? { id: line.lineId } : {}),
      categoryId: line.categoryId,
      amount: cents(sign * amount),
      memo: line.memo.trim() || null,
    });
  }
  if (sum !== Math.abs(total)) {
    return {
      ok: false,
      problem: `The lines add up to ${formatMoney(cents(sum), currency)}, but the total is ${formatMoney(cents(Math.abs(total)), currency)}.`,
    };
  }
  return { ok: true, lines };
}

/** Checks a draft and makes the API's input from it, or says what to fix. */
export function buildDraft(draft: TransactionDraft, accounts: AccountSummary[], currency: CurrencyCode): Built {
  const account = accounts.find((a) => a.id === draft.accountId);
  if (!account)
    return {
      ok: false,
      problem: draft.kind === "transfer" ? "Choose the account the money comes from." : "Choose an account.",
    };
  if (!draft.date) return { ok: false, problem: "Choose a date." };
  const memo = draft.memo.trim() || null;

  if (draft.kind === "transfer") {
    const to = accounts.find((a) => a.id === draft.toAccountId);
    if (!to) return { ok: false, problem: "Choose the account the money goes to." };
    if (to.id === account.id) return { ok: false, problem: "Choose two different accounts." };
    if (draft.amount.trim() === "")
      return { ok: false, problem: `Type the amount to transfer, such as ${example(25000, currency)}.` };
    const amount = parseAmount(draft.amount, cents(0), currency);
    if (amount === null) return { ok: false, problem: unreadable(draft.amount, currency) };
    if (amount <= 0) return { ok: false, problem: `Transfer an amount above ${formatMoney(cents(0), currency)}.` };
    const crossesBudget = account.onBudget !== to.onBudget;
    const transfer = { fromAccountId: account.id, toAccountId: to.id, amount, date: draft.date, memo };
    if (crossesBudget && draft.split) {
      const split = buildLines(draft, account.onBudget ? -1 : 1, currency);
      if (!split.ok) return split;
      const missing = split.lines.findIndex((l) => l.categoryId === null);
      if (missing >= 0) return { ok: false, problem: `Choose a category on line ${missing + 1} of the split.` };
      return { ok: true, kind: "transfer", body: { ...transfer, lines: split.lines } };
    }
    if (crossesBudget && !draft.categoryId) {
      const tracking = account.onBudget ? to : account;
      return { ok: false, problem: `Choose a category for money moving to or from ${tracking.name}.` };
    }
    return {
      ok: true,
      kind: "transfer",
      body: { ...transfer, categoryId: crossesBudget ? draft.categoryId : null },
    };
  }

  const sign = draft.direction === "outflow" ? -1 : 1;
  // A tracking account's transactions have no categories.
  const category = (id: string | null) => (account.onBudget ? id : null);
  let lines: TransactionBody["lines"];
  if (draft.split) {
    const split = buildLines(draft, sign, currency);
    if (!split.ok) return split;
    lines = split.lines.map((l) => ({ ...l, categoryId: category(l.categoryId) }));
  } else {
    if (draft.amount.trim() === "")
      return { ok: false, problem: `Type the amount, such as ${example(1250, currency)}.` };
    const amount = parseAmount(draft.amount, cents(0), currency);
    if (amount === null) return { ok: false, problem: unreadable(draft.amount, currency) };
    lines = [
      {
        ...(draft.lineId ? { id: draft.lineId } : {}),
        categoryId: category(draft.categoryId),
        amount: cents(sign * Math.abs(amount)),
      },
    ];
  }
  return {
    ok: true,
    kind: "transaction",
    body: {
      accountId: account.id,
      date: draft.date,
      payee: draft.payee.trim() || null,
      memo,
      cleared: draft.cleared ? "cleared" : "uncleared",
      lines,
    },
  };
}

/** What `buildDraft` says to fix in a draft, or null when it can be saved. */
export function draftProblem(draft: TransactionDraft, accounts: AccountSummary[], currency: CurrencyCode) {
  const built = buildDraft(draft, accounts, currency);
  return built.ok ? null : built.problem;
}

/** A category column: a name, or "needs" when there still has to be one. */
export type CategoryLabel = { kind: "name"; text: string } | { kind: "needs" } | { kind: "none" };

/** What a row shows for one line of a split. */
export interface LineLabel {
  id: string;
  category: CategoryLabel;
  memo: string | null;
  amount: number;
}

interface Accounts {
  accountId: string;
  transferAccountId: string | null;
}

/** Whether a transaction's own lines need a category (`needsCategory` in `domain/approvals.ts`). */
const takesCategory = (t: Accounts, onBudget: (id: string) => boolean) =>
  onBudget(t.accountId) && !(t.transferAccountId && onBudget(t.transferAccountId));

/** The same for a scheduled one. A transfer's category goes to its budget side, whichever account it's scheduled in. */
export const scheduleTakesCategory = (t: Accounts, onBudget: (id: string) => boolean) =>
  t.transferAccountId ? onBudget(t.accountId) !== onBudget(t.transferAccountId) : onBudget(t.accountId);

export interface RowLabels {
  payee: string;
  category: CategoryLabel;
  /** A split's lines, which go under its row. */
  lines?: LineLabel[];
}

/**
 * What a register row shows in its payee and category columns. A starting balance that's owed, such as a card's,
 * is negative income in the plan, so its category is called something else here.
 */
export function rowLabels(
  t: RegisterTransaction,
  accountName: (id: string) => string,
  categoryName: (id: string) => string,
  onBudget: (id: string) => boolean,
  isIncome: (categoryId: string) => boolean,
): RowLabels {
  const other = t.transferAccountId && accountName(t.transferAccountId);
  const payee = other ? `Transfer ${t.amount < 0 ? "to" : "from"} ${other}` : (t.payee ?? "No payee");
  const needs = takesCategory(t, onBudget);
  const category = (categoryId: string | null | undefined): CategoryLabel =>
    categoryId ? { kind: "name", text: categoryName(categoryId) } : { kind: needs ? "needs" : "none" };
  if (t.lines.length > 1) {
    return {
      payee,
      category: { kind: "name", text: "Split" },
      lines: t.lines.map((l) => ({ id: l.id, category: category(l.categoryId), memo: l.memo, amount: l.amount })),
    };
  }
  const categoryId = t.lines[0]?.categoryId;
  if (t.amount < 0 && categoryId && isIncome(categoryId) && isStartingBalance(t.payee))
    return { payee, category: { kind: "name", text: STARTING_BALANCE } };
  return {
    payee,
    category: other && !categoryId && !needs ? { kind: "name", text: "Transfer" } : category(categoryId),
  };
}
