/**
 * What Allot holds, as the browser needs it to update a plan that follows YNAB (technical design §10.6).
 * The Worker answers three texts that D1 wrote as JSON (`worker/services/followYnab.ts`): rows of values,
 * in the order of the tuples here. `edited` is 1 when the row was last changed in Allot, not by the
 * import or an update.
 */
import type { CategoryMonth, PlanMonth } from "../budget";
import { type Cents, cents } from "../money";
import type { Month } from "../months";
import type { AllotAccountKind, ImportScheduled, ImportTransaction } from "./map";
import { type PackedFigures, unpack } from "./packFigures";

type Flag = 0 | 1;
type ScheduledFrequency = ImportScheduled["frequency"];

export interface FollowText {
  revision: number;
  serverKnowledge: number | null;
  figures: PackedFigures;
  accounts: [string, string | null, string, AllotAccountKind, Flag, Flag, number, Flag][];
  groups: [string, string, number, Flag, "income" | null, Flag, Flag][];
  categories: [string, string | null, string, string, "spending" | "income", number, Flag, Flag, Flag][];
  payees: [string, string | null, string, Flag][];
  scheduled: [
    string,
    string | null,
    string,
    string | null,
    ScheduledFrequency,
    string,
    string,
    number,
    string | null,
    string | null,
    Flag,
    Flag,
  ][];
  scheduledLines: [string, string, string | null, number, string | null, Flag][];
  assignments: [Month, string, number, Flag][];
  monthNotes: [Month, string, Flag][];
  planMonths: [Month, number, number, number, number, number, number, number][];
  categoryMonths: [Month, string, number, number, number, number][];
}
export interface FollowTransactionsText {
  revision: number;
  transactions: [
    string,
    string,
    string,
    number,
    string | null,
    string | null,
    string | null,
    ImportTransaction["cleared"],
    Flag,
    string | null,
    string,
    Flag,
    Flag,
  ][];
}
export interface FollowLinesText {
  revision: number;
  lines: [string, string, string | null, number, string | null, Flag, Flag][];
}

export interface AllotAccount {
  id: string;
  ynabId: string | null;
  name: string;
  kind: AllotAccountKind;
  onBudget: boolean;
  closed: boolean;
  sort: number;
  edited: boolean;
}
export interface AllotGroup {
  id: string;
  name: string;
  sort: number;
  hidden: boolean;
  system: "income" | null;
  deleted: boolean;
  edited: boolean;
}
export interface AllotCategory {
  id: string;
  ynabId: string | null;
  groupId: string;
  name: string;
  role: "spending" | "income";
  sort: number;
  hidden: boolean;
  deleted: boolean;
  edited: boolean;
}
export interface AllotPayee {
  id: string;
  ynabId: string | null;
  name: string;
  edited: boolean;
}
export interface AllotLine {
  id: string;
  categoryId: string | null;
  amount: Cents;
  memo: string | null;
}
export interface AllotTransaction extends Omit<ImportTransaction, "source"> {
  source: string;
  deleted: boolean;
  /** The transaction or any of its lines was changed in Allot. */
  edited: boolean;
  /** One of its lines is shared and on a tab, so it can't change until it's taken off. */
  onTab: boolean;
  lines: AllotLine[];
}
export interface AllotScheduled extends Omit<ImportScheduled, "ynabId"> {
  ynabId: string | null;
  deleted: boolean;
  edited: boolean;
}

export interface FollowState {
  revision: number;
  /** YNAB's count of the changes to its plan at the last update. Null when Allot didn't keep it yet. */
  serverKnowledge: number | null;
  accounts: Map<string, AllotAccount>;
  groups: Map<string, AllotGroup>;
  categories: Map<string, AllotCategory>;
  payees: Map<string, AllotPayee>;
  transactions: Map<string, AllotTransaction>;
  scheduled: Map<string, AllotScheduled>;
  /** By `assignedKey`. */
  assignments: Map<string, { month: Month; categoryId: string; amount: Cents; edited: boolean }>;
  /**
   * What YNAB had assigned at the last update, by `assignedKey`. Assigning $0 in Allot removes the row, so
   * this is what tells money taken away in Allot from money newly assigned in YNAB.
   */
  assignedBefore: Map<string, Cents>;
  monthNotes: Map<Month, { notes: string; edited: boolean }>;
  planMonths: Map<Month, PlanMonth>;
  categoryMonths: Map<string, CategoryMonth>;
}

export const assignedKey = (month: Month, categoryId: string) => `${month}|${categoryId}`;

/** The three texts as one state, or null when the plan changed between them: read them again. */
export function readFollowState(plan: string, transactions: string, lines: string): FollowState | null {
  const p = JSON.parse(plan) as FollowText;
  const t = JSON.parse(transactions) as FollowTransactionsText;
  const l = JSON.parse(lines) as FollowLinesText;
  if (p.revision !== t.revision || p.revision !== l.revision) return null;
  const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));

  const scheduled = byId(
    p.scheduled.map(
      ([
        id,
        ynabId,
        accountId,
        transferAccountId,
        frequency,
        firstDate,
        nextDate,
        amount,
        payeeId,
        memo,
        deleted,
        edited,
      ]): AllotScheduled => ({
        id,
        ynabId,
        accountId,
        transferAccountId,
        frequency,
        firstDate,
        nextDate,
        amount: cents(amount),
        payeeId,
        memo,
        lines: [],
        deleted: deleted === 1,
        edited: edited === 1,
      }),
    ),
  );
  for (const [id, scheduledId, categoryId, amount, memo, edited] of p.scheduledLines) {
    const owner = scheduled.get(scheduledId);
    if (!owner) continue;
    owner.lines.push({ id, categoryId, amount: cents(amount), memo });
    if (edited) owner.edited = true;
  }
  const allTransactions = byId(
    t.transactions.map(
      ([
        id,
        accountId,
        date,
        amount,
        payeeId,
        payeeRaw,
        memo,
        cleared,
        needsReview,
        transferTransactionId,
        source,
        deleted,
        edited,
      ]): AllotTransaction => ({
        id,
        accountId,
        date,
        amount: cents(amount),
        payeeId,
        payeeRaw,
        memo,
        cleared,
        needsReview: needsReview === 1,
        transferTransactionId,
        source,
        deleted: deleted === 1,
        edited: edited === 1,
        onTab: false,
        lines: [],
      }),
    ),
  );
  for (const [id, transactionId, categoryId, amount, memo, edited, onTab] of l.lines) {
    const owner = allTransactions.get(transactionId);
    if (!owner) continue;
    owner.lines.push({ id, categoryId, amount: cents(amount), memo });
    if (edited) owner.edited = true;
    if (onTab) owner.onTab = true;
  }
  return {
    revision: p.revision,
    serverKnowledge: p.serverKnowledge,
    accounts: byId(
      p.accounts.map(([id, ynabId, name, kind, onBudget, closed, sort, edited]) => ({
        id,
        ynabId,
        name,
        kind,
        onBudget: onBudget === 1,
        closed: closed === 1,
        sort,
        edited: edited === 1,
      })),
    ),
    groups: byId(
      p.groups.map(([id, name, sort, hidden, system, deleted, edited]) => ({
        id,
        name,
        sort,
        hidden: hidden === 1,
        system,
        deleted: deleted === 1,
        edited: edited === 1,
      })),
    ),
    categories: byId(
      p.categories.map(([id, ynabId, groupId, name, role, sort, hidden, deleted, edited]) => ({
        id,
        ynabId,
        groupId,
        name,
        role,
        sort,
        hidden: hidden === 1,
        deleted: deleted === 1,
        edited: edited === 1,
      })),
    ),
    payees: byId(p.payees.map(([id, ynabId, name, edited]) => ({ id, ynabId, name, edited: edited === 1 }))),
    transactions: allTransactions,
    scheduled,
    assignments: new Map(
      p.assignments.map(([month, categoryId, amount, edited]) => [
        assignedKey(month, categoryId),
        { month, categoryId, amount: cents(amount), edited: edited === 1 },
      ]),
    ),
    assignedBefore: new Map(
      unpack(p.figures)
        .categoryMonths.filter((r) => r.assigned !== 0)
        .map((r) => [assignedKey(r.month, r.categoryId), r.assigned]),
    ),
    monthNotes: new Map(p.monthNotes.map(([month, notes, edited]) => [month, { notes, edited: edited === 1 }])),
    planMonths: new Map(
      p.planMonths.map(
        ([
          month,
          income,
          uncategorised,
          uncategorisedAvailable,
          uncategorisedCount,
          assigned,
          overspentIn,
          fundsToDate,
        ]) => [
          month,
          {
            month,
            income: cents(income),
            uncategorised: cents(uncategorised),
            uncategorisedAvailable: cents(uncategorisedAvailable),
            uncategorisedCount,
            assigned: cents(assigned),
            overspentIn: cents(overspentIn),
            fundsToDate: cents(fundsToDate),
          },
        ],
      ),
    ),
    categoryMonths: new Map(
      p.categoryMonths.map(([month, categoryId, assigned, activity, available, overspent]) => [
        assignedKey(month, categoryId),
        {
          month,
          categoryId,
          assigned: cents(assigned),
          activity: cents(activity),
          available: cents(available),
          overspent: cents(overspent),
        },
      ]),
    ),
  };
}
