/**
 * Keeps the stored monthly totals and account balances right after a change (technical design §6.2).
 *
 * The change hasn't been written yet: it goes in the same atomic batch as the totals. So this reads the
 * stored data, applies the change in memory, runs the engine from the earliest month the change touches, for
 * the categories it touches, and returns statements for only the rows whose values differ.
 */
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  isNotNull,
  isNull,
  max,
  min,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { alias, type SQLiteColumn, type SQLiteTable } from "drizzle-orm/sqlite-core";
import {
  type BudgetState,
  countsInPlan,
  type EngineAccount,
  type EngineAssignment,
  type EngineCategory,
  type EngineLine,
  isEmptyMonth,
  monthBefore,
  type OtherCategories,
  type PlanData,
  type PlanMonth,
  rebuild,
  recalculateFrom,
  shortfall,
} from "../../domain/budget";
import { cents } from "../../domain/money";
import { addMonths, laterMonth, type Month, monthOf, monthRange } from "../../domain/months";
import * as s from "../../db/schema";
import { among } from "../chunks";
import type { Db } from "../env";
import { together } from "../together";
import { changedRows, type RowChange } from "./changes";

/** Rows per multi-row upsert, within D1's 100 bound values per statement. */
const ACCOUNT_ROWS_PER_STATEMENT = 25;

/** Whether two versions of a row differ in any of these. A row that's added or removed always does. */
const differ = <T>(before: T | null, after: T | null, facts: (row: T) => unknown[]) =>
  !before || !after || facts(before).some((fact, i) => fact !== facts(after)[i]);

/** Whether a transaction's change alters what its lines do to the plan, also those that stay as they were. */
const movesItsLines = ({ before, after }: Extract<RowChange, { table: "transactions" }>) =>
  differ(before, after, (t) => [t.accountId, t.date, t.transferTransactionId === null, t.deletedAt === null]);

/** Whether a line's own change alters the plan. */
const movesMoney = ({ before, after }: Extract<RowChange, { table: "transaction_lines" }>) =>
  differ(before, after, (l) => [l.categoryId, l.month, l.amount]);

/**
 * The earliest month a change set affects, or "all" when it changes how the engine sees accounts or
 * categories (which needs a rebuild). Null when it doesn't affect any totals: a payee, a memo, or a cleared
 * mark. An account or category that's removed has no lines or assignments but those removed with it.
 */
export function earliestMonth(changes: readonly RowChange[]): Month | null {
  let earliest: Month | null = null;
  const consider = (month: Month) => {
    if (earliest === null || month < earliest) earliest = month;
  };
  for (const change of changes) {
    switch (change.table) {
      case "transactions":
        if (movesItsLines(change)) {
          for (const row of [change.before, change.after]) if (row) consider(monthOf(row.date));
        }
        break;
      case "transaction_lines":
        if (movesMoney(change)) {
          for (const row of [change.before, change.after]) if (row) consider(row.month);
        }
        break;
      case "assignments":
        for (const row of [change.before, change.after]) if (row) consider(row.month);
        break;
      case "accounts":
        if (change.before && change.after && change.before.onBudget !== change.after.onBudget) return "all";
        break;
      case "categories":
        if (change.before && change.after && change.before.role !== change.after.role) return "all";
        break;
      default:
        break;
    }
  }
  return earliest;
}

interface TransactionFacts {
  accountId: string;
  /** The other side's account, for a transfer. Null otherwise. */
  otherAccountId: string | null;
  deleted: boolean;
}

/** What the totals need to know about a plan whatever the change is. Not run yet, so a write reads it with its revision. */
export const planFactReads = (db: Db, planId: string | SQL) => ({
  // Asked for apart, SQLite takes each from the end of the index. Together, it reads every month.
  first: db
    .select({ month: min(s.planMonths.month) })
    .from(s.planMonths)
    .where(eq(s.planMonths.planId, planId)),
  last: db
    .select({ month: max(s.planMonths.month) })
    .from(s.planMonths)
    .where(eq(s.planMonths.planId, planId)),
  accounts: db
    .select({ id: s.accounts.id, onBudget: s.accounts.onBudget })
    .from(s.accounts)
    .where(eq(s.accounts.planId, planId)),
  categories: db
    .select({ id: s.categories.id, role: s.categories.role })
    .from(s.categories)
    .where(eq(s.categories.planId, planId)),
});
export type PlanFacts = { [K in keyof ReturnType<typeof planFactReads>]: Awaited<ReturnType<typeof planFactReads>[K]> };

interface TotalsOptions {
  rebuild?: boolean;
  /** Given when they have been read already. */
  facts?: PlanFacts;
}

/** Statements that bring the stored totals in line with the plan after `changes`. They go after the changes' own. */
export async function totalsStatements(
  db: Db,
  planId: string,
  changes: readonly RowChange[],
  currentMonth: Month,
  options: TotalsOptions = {},
): Promise<BatchItem<"sqlite">[]> {
  const accounts = options.rebuild
    ? (await accountTotalsDiffer(db, planId))
      ? [accountTotalsStatement(db, planId)]
      : []
    : accountChangeStatements(db, changes);
  return [...accounts, ...(await monthStatements(db, planId, changes, currentMonth, options))];
}

/** What a transaction adds to its account's stored figures. */
function accountFigures(row: s.Transaction | null) {
  if (!row || row.deletedAt !== null) return { balance: 0, clearedBalance: 0, toApprove: 0 };
  return {
    balance: row.amount,
    clearedBalance: row.cleared === "uncleared" ? 0 : row.amount,
    toApprove: row.needsReview ? 1 : 0,
  };
}

/**
 * Adds the difference the changed transactions make to their accounts, so no other transaction is read. A
 * reconciliation marks its transactions outside the change set: they were cleared already, so nothing here changes.
 */
function accountChangeStatements(db: Db, changes: readonly RowChange[]): BatchItem<"sqlite">[] {
  const gone = new Set(changes.flatMap((c) => (c.table === "accounts" && c.before && !c.after ? [c.before.id] : [])));
  const differences = new Map<string, { balance: number; clearedBalance: number; toApprove: number }>();
  const add = (row: s.Transaction | null, sign: 1 | -1) => {
    // A removed account's totals go with it.
    if (!row || gone.has(row.accountId)) return;
    const total = differences.get(row.accountId) ?? { balance: 0, clearedBalance: 0, toApprove: 0 };
    const own = accountFigures(row);
    for (const k of ACCOUNT_VALUES) total[k] += sign * own[k];
    differences.set(row.accountId, total);
  };
  for (const change of changes) {
    if (change.table !== "transactions") continue;
    add(change.before, -1);
    add(change.after, 1);
  }
  const rows = [...differences]
    .filter(([, d]) => ACCOUNT_VALUES.some((k) => d[k] !== 0))
    .map(([accountId, d]) => ({ accountId, ...d }));
  const statements: BatchItem<"sqlite">[] = [];
  for (let i = 0; i < rows.length; i += ACCOUNT_ROWS_PER_STATEMENT) {
    statements.push(
      db
        .insert(s.accountTotals)
        .values(rows.slice(i, i + ACCOUNT_ROWS_PER_STATEMENT))
        .onConflictDoUpdate({
          target: s.accountTotals.accountId,
          set: Object.fromEntries(
            ACCOUNT_VALUES.map((k) => [
              k,
              sql`${s.accountTotals[k]} + ${sql.raw(`excluded.${s.accountTotals[k].name}`)}`,
            ]),
          ),
        }),
    );
  }
  return statements;
}

/** Every account's figures, added up from its transactions. */
const accountsAddedUp = (planId: string) => sql`
  SELECT a.id AS account_id, coalesce(sum(t.amount), 0) AS balance,
    coalesce(sum(CASE WHEN t.cleared <> 'uncleared' THEN t.amount END), 0) AS cleared_balance, coalesce(sum(t.needs_review), 0) AS to_approve
  FROM accounts a LEFT JOIN transactions t ON t.account_id = a.id AND t.deleted_at IS NULL
  WHERE a.plan_id = ${planId} GROUP BY a.id`;

/** Whether any account's stored figures aren't what its transactions add up to. */
async function accountTotalsDiffer(db: Db, planId: string): Promise<boolean> {
  const found = await db.all(sql`
    SELECT 1 FROM (${accountsAddedUp(planId)}) r LEFT JOIN account_totals o ON o.account_id = r.account_id
    WHERE r.balance <> coalesce(o.balance, 0) OR r.cleared_balance <> coalesce(o.cleared_balance, 0) OR r.to_approve <> coalesce(o.to_approve, 0) LIMIT 1`);
  return found.length > 0;
}

/** Stores every account's figures again from its transactions, writing only those that differ: for imports, which store thousands at once. */
export function accountTotalsStatement(db: Db, planId: string): BatchItem<"sqlite"> {
  return db
    .insert(s.accountTotals)
    .select(sql`SELECT * FROM (${accountsAddedUp(planId)}) WHERE true`)
    .onConflictDoUpdate({
      target: s.accountTotals.accountId,
      set: Object.fromEntries(ACCOUNT_VALUES.map((k) => [k, sql.raw(`excluded.${s.accountTotals[k].name}`)])),
      setWhere: sql.raw(
        ACCOUNT_VALUES.map(
          (k) => `account_totals.${s.accountTotals[k].name} <> excluded.${s.accountTotals[k].name}`,
        ).join(" OR "),
      ),
    });
}

async function monthStatements(
  db: Db,
  planId: string,
  changes: readonly RowChange[],
  currentMonth: Month,
  options: TotalsOptions,
): Promise<BatchItem<"sqlite">[]> {
  const touched = options.rebuild ? "all" : earliestMonth(changes);
  if (touched === null) return [];

  const facts = options.facts ?? (await together(db, planFactReads(db, planId)));
  const storedFirst = facts.first[0]?.month ?? null;
  const storedLast = facts.last[0]?.month ?? null;

  const changed = await loadChanged(db, facts, changes);
  if (touched === "all" || storedFirst === null || storedLast === null || touched < storedFirst) {
    const found = await together(db, {
      ...planDataReads(db, planId, changed, null, null, null),
      ...storedReads(db, planId, null, null, null),
    });
    const data = planData(found, changed, null, null);
    const state = rebuild(data, currentMonth, storedFirst ?? undefined);
    return diffStatements(db, planId, state, found, state.planMonths.at(-1)!.month, storedLast);
  }

  // Start no later than the month after the last stored one, so the engine always has the month before.
  const from = touched < addMonths(storedLast, 1) ? touched : addMonths(storedLast, 1);
  const before = monthBefore(from);

  // A category's months depend on no other's, so only the ones the change touches are worked out: on Cloudflare's
  // free plan a request has 10 ms of CPU time, too little for every category since a month years ago. A month
  // that isn't stored yet needs every category, to carry its money into it.
  const reached = [...countedLines(changed), ...changed.assignments.values()].reduce(
    (m, x) => laterMonth(m, x.month),
    currentMonth,
  );
  const only = reached <= storedLast ? [...changed.touchedCategories] : null;

  // Months stored ahead that nothing is in any more aren't worked out, and go (`diffStatements`).
  const ahead = storedLast > currentMonth ? lastMonthReads(db, planId, changed, currentMonth) : null;

  // With every month named, not only the first, SQLite goes straight to the categories' rows: the key is by month,
  // then category. That reads about two rows for each category and one more, every month. Going through the whole
  // month reads one for each of the plan's categories, which is less when the change touches many of them.
  const months = only && 1 + 2 * only.length < changed.categories.size ? monthRange(from, storedLast) : null;

  const { previous, planBefore, lastLine, lastAssignment, ...found } = await together(db, {
    ...planDataReads(db, planId, changed, from, only, months),
    ...storedReads(db, planId, from, only, months),
    lastLine: ahead?.lastLine ?? null,
    lastAssignment: ahead?.lastAssignment ?? null,
    previous: db
      .select({ categoryId: s.categoryMonths.categoryId, available: s.categoryMonths.available })
      .from(s.categoryMonths)
      .where(
        and(
          eq(s.categoryMonths.planId, planId),
          eq(s.categoryMonths.month, before),
          only ? among(s.categoryMonths.categoryId, only) : undefined,
        ),
      ),
    planBefore: db
      .select()
      .from(s.planMonths)
      .where(and(eq(s.planMonths.planId, planId), eq(s.planMonths.month, before))),
  });
  const [planMonth] = planBefore;
  const through = [...lastLine, ...lastAssignment].reduce((m, x) => laterMonth(m, x.month), currentMonth);
  const state = recalculateFrom(
    planData(found, changed, from, only),
    from,
    through,
    {
      categoryMonths: previous.map((r) => ({ ...r, available: cents(r.available) })),
      planMonth: planMonth
        ? { fundsToDate: cents(planMonth.fundsToDate), uncategorisedAvailable: cents(planMonth.uncategorisedAvailable) }
        : null,
    },
    only
      ? otherCategories(
          [...planBefore, ...found.storedPlanMonths],
          [...previous.map((r) => ({ ...r, month: before, assigned: 0 })), ...found.storedCategoryMonths],
        )
      : [],
  );
  return diffStatements(db, planId, state, found, state.planMonths.at(-1)?.month ?? through, storedLast);
}

/**
 * What the categories that aren't being worked out add to each month: the plan's stored totals, less what the
 * ones being worked out (`own`) had in them. No other category's rows are read. A month's overspending is
 * stored with the month after, so the last month has none here, and nothing after it needs it.
 */
function otherCategories(
  planMonths: readonly (typeof s.planMonths.$inferSelect)[],
  own: readonly { month: Month; assigned: number; available: number }[],
): OtherCategories[] {
  const owned = new Map<Month, { assigned: number; overspent: number }>();
  for (const row of own) {
    const total = owned.get(row.month) ?? { assigned: 0, overspent: 0 };
    total.assigned += row.assigned;
    total.overspent += shortfall(row.available);
    owned.set(row.month, total);
  }
  return planMonths.map((p, i) => {
    const { assigned, overspent } = owned.get(p.month) ?? { assigned: 0, overspent: 0 };
    const next = planMonths[i + 1];
    return {
      month: p.month,
      assigned: cents(p.assigned - assigned),
      overspent: cents(next ? next.overspentIn - shortfall(p.uncategorisedAvailable) - overspent : 0),
    };
  });
}

interface Changed {
  /** Every account and category of the plan, with the change applied. */
  accounts: Map<string, EngineAccount>;
  categories: Map<string, EngineCategory>;
  /** The transactions the change touches, and every line they'll have. */
  transactionIds: string[];
  lines: EngineLine[];
  /** The assignments the change touches, as they'll be: $0 for one it removes. */
  assignments: Map<string, EngineAssignment>;
  /**
   * The categories whose months the change can alter: where its lines and assignments were, and where they'll be.
   * The other lines of a split count only when the transaction itself moves them.
   */
  touchedCategories: Set<string>;
}

/** The plan's accounts and categories, and everything the change touches, with the change applied. */
async function loadChanged(db: Db, plan: PlanFacts, changes: readonly RowChange[]): Promise<Changed> {
  const transactionChanges = changedRows(changes, "transactions");
  const lineChanges = changedRows(changes, "transaction_lines");
  const transactionIds = new Set(transactionChanges.keys());
  for (const change of changes) {
    if (change.table === "transaction_lines")
      for (const row of [change.before, change.after]) if (row) transactionIds.add(row.transactionId);
  }
  const ids = [...transactionIds];

  const otherSide = alias(s.transactions, "other_side");
  const storedLines =
    ids.length === 0
      ? []
      : await db
          .select({
            id: s.transactionLines.id,
            transactionId: s.transactionLines.transactionId,
            categoryId: s.transactionLines.categoryId,
            amount: s.transactionLines.amount,
            month: s.transactionLines.month,
            accountId: s.transactions.accountId,
            otherAccountId: otherSide.accountId,
            deleted: sql<number>`${s.transactions.deletedAt} IS NOT NULL`,
          })
          .from(s.transactionLines)
          .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
          .leftJoin(otherSide, eq(otherSide.id, s.transactions.transferTransactionId))
          .where(among(s.transactionLines.transactionId, ids));

  const accounts = new Map<string, EngineAccount>(plan.accounts.map((a) => [a.id, a]));
  for (const [id, row] of changedRows(changes, "accounts")) {
    if (row) accounts.set(id, row);
    else accounts.delete(id);
  }
  const categories = new Map<string, EngineCategory>(plan.categories.map((c) => [c.id, c]));
  for (const [id, row] of changedRows(changes, "categories")) {
    if (row) categories.set(id, row);
    else categories.delete(id);
  }

  // A line can change on its own (a category's history moving elsewhere): its transaction is then as stored.
  const facts = new Map<string, TransactionFacts | null>();
  for (const l of storedLines)
    facts.set(l.transactionId, {
      accountId: l.accountId,
      otherAccountId: l.otherAccountId,
      deleted: Boolean(l.deleted),
    });
  // Whatever makes, moves or ends a transfer changes both its sides, so the other one is here or as stored.
  const otherAccountOf = (row: s.Transaction) =>
    row.transferTransactionId === null
      ? null
      : (transactionChanges.get(row.transferTransactionId)?.accountId ?? facts.get(row.id)?.otherAccountId ?? null);
  for (const [id, row] of transactionChanges) {
    facts.set(
      id,
      row && {
        accountId: row.accountId,
        otherAccountId: otherAccountOf(row),
        deleted: row.deletedAt !== null,
      },
    );
  }

  const lines: EngineLine[] = [];
  for (const line of [...storedLines.filter((l) => !lineChanges.has(l.id)), ...lineChanges.values()]) {
    if (!line) continue;
    const transaction = facts.get(line.transactionId);
    if (transaction === undefined)
      throw new Error(`A change to a line of transaction ${line.transactionId} must include the transaction's row.`);
    if (!transaction || transaction.deleted) continue;
    if (!accounts.has(transaction.accountId))
      throw new Error(`Transaction in unknown account ${transaction.accountId}.`);
    lines.push({
      transactionId: line.transactionId,
      accountId: transaction.accountId,
      categoryId: line.categoryId,
      month: line.month,
      amount: cents(line.amount),
      betweenBudgetAccounts: isBudgetTransfer(transaction, accounts),
    });
  }

  const assignments = new Map<string, EngineAssignment>();
  const touchedCategories = new Set(changedRows(changes, "categories").keys());
  const touch = (row: { categoryId: string | null } | null) => {
    if (row?.categoryId) touchedCategories.add(row.categoryId);
  };
  const moved = new Set(
    changes.flatMap((c) => (c.table === "transactions" && movesItsLines(c) ? [(c.after ?? c.before)!.id] : [])),
  );
  storedLines.filter((l) => moved.has(l.transactionId)).forEach(touch);
  for (const change of changes) {
    if (change.table === "assignments" || (change.table === "transaction_lines" && movesMoney(change)))
      [change.before, change.after].forEach(touch);
    if (change.table !== "assignments") continue;
    const row = (change.after ?? change.before)!;
    assignments.set(assignmentKey(row), {
      categoryId: row.categoryId,
      month: row.month,
      amount: cents(change.after?.amount ?? 0),
    });
  }
  return { accounts, categories, transactionIds: ids, lines, assignments, touchedCategories };
}

/** Whether a transaction is one side of a transfer between two budget accounts, which needs no category. */
const isBudgetTransfer = (t: TransactionFacts, accounts: Changed["accounts"]) =>
  [t.accountId, t.otherAccountId].every((id) => id !== null && accounts.get(id)?.onBudget);

const assignmentKey = (a: { month: string; categoryId: string }) => `${a.month}|${a.categoryId}`;

/** The lines of the transactions a change touches that affect the plan. */
const countedLines = ({ accounts, lines }: Changed) =>
  lines.filter((l) => countsInPlan(l, accounts.get(l.accountId)?.onBudget ?? false));

/** The last month after this one with a line that affects the plan, and with an assignment, besides what the change touches. */
function lastMonthReads(db: Db, planId: string, changed: Changed, currentMonth: Month) {
  const l = s.transactionLines;
  const a = s.assignments;
  return {
    lastLine: db
      .select({ month: l.month })
      .from(l)
      .innerJoin(s.transactions, eq(s.transactions.id, l.transactionId))
      .where(and(eq(l.planId, planId), gt(l.month, currentMonth), countedElsewhere(changed)))
      .orderBy(desc(l.month))
      .limit(1),
    lastAssignment: db
      .select({ month: a.month })
      .from(a)
      .where(
        and(
          eq(a.planId, planId),
          gt(a.month, currentMonth),
          not(among(sql`(${a.month} || '|' || ${a.categoryId})`, [...changed.assignments.keys()])),
        ),
      )
      .orderBy(desc(a.month))
      .limit(1),
  };
}

/** The categories income goes to. */
const incomeOf = (categories: Changed["categories"]) =>
  [...categories.values()].filter((c) => c.role === "income").map((c) => c.id);

/** Which lines, joined with their transactions, affect the plan and aren't in a transaction the change touches. */
const countedElsewhere = ({ accounts, transactionIds }: Changed) => {
  const onBudget = [...accounts.values()].filter((a) => a.onBudget).map((a) => a.id);
  return and(
    not(among(s.transactionLines.transactionId, transactionIds)),
    isNull(s.transactions.deletedAt),
    among(s.transactions.accountId, onBudget),
    or(
      isNotNull(s.transactionLines.categoryId),
      isNull(s.transactions.transferTransactionId),
      // The other side is looked up only for a transfer with no category.
      sql`NOT EXISTS (SELECT 1 FROM transactions o WHERE o.id = ${s.transactions.transferTransactionId} AND ${among(sql`o.account_id`, onBudget)})`,
    ),
  );
};

/**
 * Reads what the engine needs from a month on (or from the start), for these categories (or all), for `planData`.
 * With categories, `months` names each month to read their assignments in.
 * D1 adds up the lines the change doesn't touch: its time doesn't count as the Worker's.
 */
function planDataReads(
  db: Db,
  planId: string,
  changed: Changed,
  from: Month | null,
  only: readonly string[] | null,
  months: readonly Month[] | null,
) {
  const income = incomeOf(changed.categories);
  const l = s.transactionLines;
  const tx = s.transactions;
  const sumsOf = (which: SQL | undefined) =>
    db
      .select({
        categoryId: l.categoryId,
        month: l.month,
        amount: sql<number>`sum(${l.amount})`,
        transactions: sql<number>`count(DISTINCT ${l.transactionId})`,
      })
      .from(l)
      .innerJoin(tx, eq(tx.id, l.transactionId))
      .where(
        and(eq(l.planId, planId), from === null ? undefined : gte(l.month, from), which, countedElsewhere(changed)),
      )
      .groupBy(l.categoryId, l.month);
  return {
    // Income and lines that need a category belong to the plan's own months, so they're always read. The two are
    // asked for apart: joined with OR, SQLite reads every category's lines.
    sums: sumsOf(only ? among(l.categoryId, [...only, ...income]) : undefined),
    uncategorised: only ? sumsOf(isNull(l.categoryId)) : null,
    assignments: db
      .select({ categoryId: s.assignments.categoryId, month: s.assignments.month, amount: s.assignments.amount })
      .from(s.assignments)
      .where(
        and(
          eq(s.assignments.planId, planId),
          inMonths(s.assignments.month, from, months),
          only ? among(s.assignments.categoryId, only) : undefined,
        ),
      ),
  };
}

type Found<Reads> = { [K in keyof Reads]: Awaited<NonNullable<Reads[K]>> };

/** What `planDataReads` found, with the change applied. */
function planData(
  found: Found<ReturnType<typeof planDataReads>>,
  changed: Changed,
  from: Month | null,
  only: readonly string[] | null,
): PlanData {
  const { accounts, categories, assignments } = changed;
  const inRange = (x: { month: Month }) => from === null || x.month >= from;
  const wanted = only && new Set([...only, ...incomeOf(categories)]);
  return {
    accounts: [...accounts.values()],
    categories: [...categories.values()].filter((c) => !wanted || wanted.has(c.id)),
    // A split's lines in categories that aren't worked out are in the plan's stored totals already.
    lines: changed.lines.filter((l) => inRange(l) && (!wanted || l.categoryId === null || wanted.has(l.categoryId))),
    sums: [...found.sums, ...found.uncategorised].map((r) => ({ ...r, amount: cents(r.amount) })),
    assignments: [
      ...found.assignments
        .filter((a) => !assignments.has(assignmentKey(a)))
        .map((a) => ({ ...a, amount: cents(a.amount) })),
      ...[...assignments.values()].filter((a) => a.amount !== 0 && inRange(a)),
    ],
  };
}

/** The columns of each stored table that are worked out. */
const ACCOUNT_VALUES = ["balance", "clearedBalance", "toApprove"] as const;
const CATEGORY_VALUES = ["assigned", "activity", "available", "overspent"] as const;
const PLAN_VALUES = [
  "income",
  "uncategorised",
  "uncategorisedAvailable",
  "uncategorisedCount",
  "assigned",
  "overspentIn",
  "fundsToDate",
] as const;

/** Rows to insert, every column given, as one JSON value: far less work for the Worker than a bound value for each. */
function rowsOf<T extends SQLiteTable>(table: T, rows: T["$inferInsert"][]) {
  const names = Object.keys(getTableColumns(table));
  const json = JSON.stringify(rows.map((row) => names.map((n) => (row as Record<string, unknown>)[n])));
  return sql`SELECT ${sql.raw(names.map((_, i) => `value ->> ${i}`).join(", "))} FROM json_each(${json}) WHERE true`;
}

/** Rows in these months, or without a list, from a month on (or all). */
const inMonths = (column: SQLiteColumn, from: Month | null, months: readonly Month[] | null) =>
  months ? among(column, months) : from === null ? undefined : gte(column, from);

/**
 * Reads the totals stored from a month on (or all), for these categories (or all), for `diffStatements`.
 * With categories, `months` names each month to read them in.
 */
const storedReads = (
  db: Db,
  planId: string,
  from: Month | null,
  only: readonly string[] | null,
  months: readonly Month[] | null,
) => ({
  storedCategoryMonths: db
    .select()
    .from(s.categoryMonths)
    .where(
      and(
        eq(s.categoryMonths.planId, planId),
        inMonths(s.categoryMonths.month, from, months),
        only ? among(s.categoryMonths.categoryId, only) : undefined,
      ),
    ),
  storedPlanMonths: db
    .select()
    .from(s.planMonths)
    .where(and(eq(s.planMonths.planId, planId), from === null ? undefined : gte(s.planMonths.month, from)))
    .orderBy(asc(s.planMonths.month)),
});

/** Statements for the rows that differ from what's stored, and to remove every month stored after `last`. */
function diffStatements(
  db: Db,
  planId: string,
  state: BudgetState,
  { storedCategoryMonths, storedPlanMonths }: Found<ReturnType<typeof storedReads>>,
  last: Month,
  storedLast: Month | null,
) {
  const kept = (row: { month: Month }) => row.month <= last;
  const stored = new Map(storedCategoryMonths.filter(kept).map((r) => [`${r.month}|${r.categoryId}`, r]));

  const upsertCategories: (typeof s.categoryMonths.$inferInsert)[] = [];
  const deleteCategories: { month: string; categoryId: string }[] = [];
  for (const row of state.categoryMonths) {
    const key = `${row.month}|${row.categoryId}`;
    const existing = stored.get(key);
    stored.delete(key);
    if (isEmptyMonth(row)) {
      if (existing) deleteCategories.push(row);
    } else if (!existing || CATEGORY_VALUES.some((k) => existing[k] !== row[k])) {
      upsertCategories.push({ planId, ...row });
    }
  }
  for (const leftover of stored.values()) deleteCategories.push(leftover);

  const storedPlanRows = new Map(storedPlanMonths.filter(kept).map((r) => [r.month, r]));
  const upsertPlan: (typeof s.planMonths.$inferInsert)[] = [];
  for (const row of state.planMonths) {
    const existing = storedPlanRows.get(row.month);
    storedPlanRows.delete(row.month);
    if (!existing || PLAN_VALUES.some((k) => existing[k] !== row[k as keyof PlanMonth]))
      upsertPlan.push({ planId, ...row });
  }

  const statements: BatchItem<"sqlite">[] = [];
  if (upsertCategories.length > 0) {
    statements.push(
      db
        .insert(s.categoryMonths)
        .select(rowsOf(s.categoryMonths, upsertCategories))
        .onConflictDoUpdate({
          target: [s.categoryMonths.planId, s.categoryMonths.month, s.categoryMonths.categoryId],
          set: Object.fromEntries(CATEGORY_VALUES.map((k) => [k, sql.raw(`excluded.${s.categoryMonths[k].name}`)])),
        }),
    );
  }
  if (deleteCategories.length > 0) {
    const gone = JSON.stringify(deleteCategories.map((r) => [planId, r.month, r.categoryId]));
    statements.push(
      db
        .delete(s.categoryMonths)
        .where(
          sql`(plan_id, month, category_id) IN (SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(${gone}))`,
        ),
    );
  }
  if (upsertPlan.length > 0) {
    statements.push(
      db
        .insert(s.planMonths)
        .select(rowsOf(s.planMonths, upsertPlan))
        .onConflictDoUpdate({
          target: [s.planMonths.planId, s.planMonths.month],
          // Notes are the person's own text, so a recalculation never overwrites them.
          set: Object.fromEntries(PLAN_VALUES.map((k) => [k, sql.raw(`excluded.${s.planMonths[k].name}`)])),
        }),
    );
  }
  for (const month of storedPlanRows.keys()) {
    statements.push(db.delete(s.planMonths).where(and(eq(s.planMonths.planId, planId), eq(s.planMonths.month, month))));
  }
  // Every category's, also those the change doesn't touch, which weren't read.
  if (storedLast !== null && storedLast > last) statements.push(...laterMonthsRemoved(db, planId, last));
  return statements;
}

/** Statements that remove the months stored after `last`. */
export const laterMonthsRemoved = (db: Db, planId: string, last: Month): BatchItem<"sqlite">[] => [
  db.delete(s.categoryMonths).where(and(eq(s.categoryMonths.planId, planId), gt(s.categoryMonths.month, last))),
  db.delete(s.planMonths).where(and(eq(s.planMonths.planId, planId), gt(s.planMonths.month, last))),
];

/**
 * Statements that would make the stored totals equal a rebuild from scratch. None means the stored
 * totals are right: the nightly check and the tests use this, and "Rebuild totals" applies it.
 */
export function rebuildStatements(db: Db, planId: string, currentMonth: Month) {
  return totalsStatements(db, planId, [], currentMonth, { rebuild: true });
}

/** "Rebuild totals": makes the stored totals equal a rebuild from scratch. Answers how many rows were wrong. */
export async function rebuildTotals(db: Db, planId: string, currentMonth: Month): Promise<number> {
  const statements = await rebuildStatements(db, planId, currentMonth);
  if (statements.length > 0) await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
  return statements.length;
}
