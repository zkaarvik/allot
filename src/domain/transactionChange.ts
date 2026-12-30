/** The activity's words for a change to a transaction or a transfer: what changed, so that two in a row can be told apart. */
import type { ScheduleFrequency } from "./schedule";

interface LineLike {
  id: string;
  categoryId: string | null;
  amount: number;
  memo: string | null;
}

export interface TransactionLike {
  accountId: string;
  /** A scheduled transfer's other account. */
  toAccountId?: string | null;
  date: string;
  /** How often a scheduled one repeats. */
  repeat?: ScheduleFrequency;
  payeeId: string | null;
  memo: string | null;
  amount: number;
  cleared: "uncleared" | "cleared" | "reconciled";
  lines: readonly LineLike[];
}

/** What changed, in the order the form has them. */
function changedFields(before: TransactionLike, after: TransactionLike): string[] {
  const split = before.lines.length > 1 || after.lines.length > 1;
  /** Whether a line was added or removed, or a kept one has something else in it. */
  const lines = (differs: (a: LineLike, b: LineLike) => boolean) =>
    before.lines.length !== after.lines.length ||
    after.lines.some((line) => {
      const was = before.lines.find((l) => l.id === line.id);
      return !was || differs(was, line);
    });
  const category = (a: LineLike, b: LineLike) => a.categoryId !== b.categoryId;
  const memo = (a: LineLike, b: LineLike) => a.memo !== b.memo;
  const fields: [name: string, changed: boolean][] = [
    ["account", before.accountId !== after.accountId || before.toAccountId !== after.toAccountId],
    ["date", before.date !== after.date],
    ["payee", before.payeeId !== after.payeeId],
    ["category", !split && lines(category)],
    ["split", split && lines((a, b) => category(a, b) || memo(a, b) || a.amount !== b.amount)],
    ["memo", before.memo !== after.memo || (!split && lines(memo))],
    ["amount", before.amount !== after.amount],
    ["repeat", before.repeat !== after.repeat],
  ];
  return fields.flatMap(([name, changed]) => (changed ? [name] : []));
}

/**
 * "Changed the date and memo of −$9.00 at Corner shop in Chequing", where `named` is the transaction as it is now.
 * A reconciled one that's only cleared after a new amount isn't mentioned, since nobody asked for that.
 */
export function describeChange(before: TransactionLike, after: TransactionLike, named: string): string {
  const fields = changedFields(before, after);
  const cleared = after.cleared !== "uncleared";
  const mark = cleared === (before.cleared !== "uncleared") ? null : cleared ? "cleared" : "not cleared";
  if (fields.length === 0) return mark ? `Marked ${named} as ${mark}` : `Changed ${named}`;
  const what = new Intl.ListFormat("en-CA").format(fields);
  return `Changed the ${what} of ${named}${mark ? ` and marked it as ${mark}` : ""}`;
}

export interface ScheduleLike {
  accountId: string;
  transferAccountId: string | null;
  frequency: ScheduleFrequency;
  nextDate: string;
  payeeId: string | null;
  memo: string | null;
  amount: number;
  lines: readonly Omit<LineLike, "id">[];
}

/**
 * A schedule as `describeChange` compares it. Its lines are written anew with each change, so they're told apart by
 * their place. A transfer can be stored from either side, and saving the form turns it to the side the money leaves,
 * which isn't a change to mention.
 */
function comparable(schedule: ScheduleLike): TransactionLike {
  const { accountId, transferAccountId, amount } = schedule;
  const turned = transferAccountId !== null && amount > 0;
  const sign = turned ? -1 : 1;
  const lines = schedule.lines.map((l, i) => ({
    id: String(i),
    categoryId: l.categoryId,
    amount: sign * l.amount,
    memo: l.memo,
  }));
  return {
    accountId: turned ? transferAccountId : accountId,
    toAccountId: turned ? accountId : transferAccountId,
    date: schedule.nextDate,
    repeat: schedule.frequency,
    payeeId: schedule.payeeId,
    memo: schedule.memo,
    amount: sign * amount,
    cleared: "uncleared",
    lines,
  };
}

/** "Changed the date and repeat of the scheduled −$1,800.00 at Hollyburn in Chequing". */
export const describeScheduleChange = (before: ScheduleLike, after: ScheduleLike, named: string) =>
  describeChange(comparable(before), comparable(after), `the scheduled ${named}`);
