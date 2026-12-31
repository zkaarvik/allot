/**
 * A plan that follows YNAB (technical design §10.6). From the import until someone accepts it, YNAB stays
 * the main record: an update brings in what changed there, and leaves what was changed in Allot.
 *
 * The browser does the work (`domain/ynab/follow.ts`), because a request here has 10 ms of CPU time on
 * Cloudflare's free plan: `followState` hands it the plan's rows as text D1 wrote, and `applyUpdate`
 * stores what it worked out. An update names the plan revision it was worked out from and is refused if
 * the plan has changed since. D1 checks the totals and transfers in the same batch, so an update that
 * doesn't add up stores nothing.
 */
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import * as s from "../../db/schema";
import { monthOf } from "../../domain/months";
import { waitsForYnab } from "../../domain/words";
import { checked } from "../chunks";
import type { Db } from "../env";
import { conflict, invalid, notFound } from "./errors";
import {
  checkLines,
  countRows,
  importAllowance,
  type ImportContext,
  importShapes as shape,
  inserts,
  isConstraint,
  references,
  refuseWhenUsedUp,
  runBatch,
  totalsQueries,
  unique,
} from "./importYnab";
import { accountTotalsStatement, laterMonthsRemoved } from "./totals";
import { newId, planRevision } from "./write";

// ——— What following turns off ———

/** Finds what says whether these plans follow YNAB, for `refuseIfFollowing`. Not run yet, so it can be read together with other things. */
export const followingRead = (db: Db, planIds: SQL | string[]) =>
  db
    .select({
      planId: s.ynabImports.planId,
      acceptedAt: s.ynabImports.acceptedAt,
      ynabPlanId: s.ynabImports.ynabPlanId,
    })
    .from(s.ynabImports)
    .where(inArray(s.ynabImports.planId, planIds));
type ImportRow = Awaited<ReturnType<typeof followingRead>>[number];

/** An import from before plans could follow YNAB doesn't know which plan it came from. */
const isFollowed = (rows: ImportRow[], planId: string) =>
  rows.some((r) => r.planId === planId && r.acceptedAt === null && r.ynabPlanId !== null);

export const followsYnab = async (db: Db, planId: string): Promise<boolean> =>
  isFollowed(await followingRead(db, [planId]), planId);

/** Refuses what would add transactions YNAB has, or never will: banks, bank files and settling up. */
export async function refuseWhileFollowing(db: Db, plan: Pick<s.Plan, "id" | "name">, what: string) {
  refuseIfFollowing(await followingRead(db, [plan.id]), plan, what);
}

/** The same, from what `followingRead` found. */
export function refuseIfFollowing(rows: ImportRow[], plan: Pick<s.Plan, "id" | "name">, what: string) {
  if (isFollowed(rows, plan.id)) {
    throw conflict("following_ynab", waitsForYnab(plan.name, what));
  }
}

// ——— Reading ———

async function following(db: Db, planId: string) {
  const row = await db.query.ynabImports.findFirst({ where: eq(s.ynabImports.planId, planId) });
  if (!row) throw notFound("import_not_found", "This plan has no YNAB import to update.");
  if (row.acceptedAt !== null) throw conflict("not_following", "This plan no longer follows YNAB.");
  if (row.ynabPlanId === null)
    throw conflict("not_following", "This plan was imported before Allot could follow YNAB. Import it again first.");
  return row;
}

/** One array from several texts, each `[row,row,…]`: a value in D1 is at most 2 MB, so long lists come a year at a time. */
const list = (parts: { rows: string }[]) =>
  `[${parts
    .map((p) => p.rows.slice(1, -1))
    .filter(Boolean)
    .join(",")}]`;

export const followParts = ["plan", "transactions", "lines"] as const;

/** The plan's rows, for `readFollowState` (`domain/ynab/followState.ts`), which has each list's columns. */
export async function followState(db: Db, planId: string, part: (typeof followParts)[number]): Promise<string> {
  const { stamps, figures, serverKnowledge } = await following(db, planId);
  const revision = await planRevision(db, planId);
  const read = async (query: SQL) => list(await db.all<{ rows: string }>(query));
  const edited = (column = "updated_at") => sql`(${sql.raw(column)} NOT IN (SELECT value FROM json_each(${stamps})))`;

  if (part === "transactions") {
    const transactions = await read(sql`
      SELECT json_group_array(json_array(id, account_id, date, amount, payee_id, payee_raw, memo, cleared, needs_review, transfer_transaction_id, source, deleted_at IS NOT NULL, ${edited()})) AS rows
      FROM transactions WHERE plan_id = ${planId} GROUP BY substr(date, 1, 4)`);
    return `{"revision":${revision},"transactions":${transactions}}`;
  }
  if (part === "lines") {
    const lines = await read(sql`
      SELECT json_group_array(json_array(l.id, l.transaction_id, l.category_id, l.amount, l.memo, ${edited("l.updated_at")}, i.tab_id IS NOT NULL)) AS rows
      FROM transaction_lines l LEFT JOIN shared_items i ON i.line_id = l.id
      WHERE l.plan_id = ${planId} GROUP BY substr(l.month, 1, 4)`);
    return `{"revision":${revision},"lines":${lines}}`;
  }
  const lists = {
    accounts: sql`SELECT json_group_array(json_array(id, ynab_id, name, kind, on_budget, closed, sort, ${edited()})) AS rows FROM accounts WHERE plan_id = ${planId}`,
    groups: sql`SELECT json_group_array(json_array(id, name, sort, hidden, system, deleted_at IS NOT NULL, ${edited()})) AS rows FROM category_groups WHERE plan_id = ${planId}`,
    categories: sql`SELECT json_group_array(json_array(id, ynab_id, group_id, name, role, sort, hidden, deleted_at IS NOT NULL, ${edited()})) AS rows FROM categories WHERE plan_id = ${planId}`,
    payees: sql`SELECT json_group_array(json_array(id, ynab_id, name, ${edited()})) AS rows FROM payees WHERE plan_id = ${planId}`,
    scheduled: sql`SELECT json_group_array(json_array(id, ynab_id, account_id, transfer_account_id, frequency, first_date, next_date, amount, payee_id, memo, deleted_at IS NOT NULL, ${edited()})) AS rows FROM scheduled_transactions WHERE plan_id = ${planId}`,
    scheduledLines: sql`SELECT json_group_array(json_array(id, scheduled_id, category_id, amount, memo, ${edited()})) AS rows FROM scheduled_transaction_lines WHERE plan_id = ${planId}`,
    assignments: sql`SELECT json_group_array(json_array(month, category_id, amount, ${edited()})) AS rows FROM assignments WHERE plan_id = ${planId} GROUP BY substr(month, 1, 4)`,
    monthNotes: sql`SELECT json_group_array(json_array(month, notes, ${edited()})) AS rows FROM month_notes WHERE plan_id = ${planId}`,
    planMonths: sql`SELECT json_group_array(json_array(month, income, uncategorised, uncategorised_available, uncategorised_count, assigned, overspent_in, funds_to_date)) AS rows FROM plan_months WHERE plan_id = ${planId}`,
    categoryMonths: sql`SELECT json_group_array(json_array(month, category_id, assigned, activity, available, overspent)) AS rows FROM category_months WHERE plan_id = ${planId} GROUP BY substr(month, 1, 4)`,
  };
  const texts: string[] = [];
  for (const [name, query] of Object.entries(lists)) texts.push(`"${name}":${await read(query)}`);
  return `{"revision":${revision},"serverKnowledge":${serverKnowledge},"figures":${figures},${texts.join(",")}}`;
}

// ——— Storing an update ———

const { id, month } = shape;
/** Most requests are far smaller (`UPDATE_STEP_ROWS`): these are for a plan reorganized in YNAB. */
const some = <T extends z.ZodType>(row: T, max = 5_000) => z.array(row).max(max);
const monthCategory = z.object({ month, categoryId: id });

export const updateInput = z.object({
  /** The plan's revision when the browser read it. */
  revision: z.number().int().min(0),
  accounts: some(shape.account),
  groups: some(shape.group),
  categories: some(shape.category),
  payees: some(z.object({ id, ynabId: id.nullable(), name: z.string().trim().min(1).max(200) })),
  transactions: some(shape.transaction, 1_000),
  scheduled: some(shape.scheduledTransaction, 1_000),
  assignments: some(shape.assignment, 1_000),
  monthNotes: some(shape.monthNote, 500),
  removed: z.object({
    groups: some(id),
    categories: some(id),
    transactions: some(id),
    scheduled: some(id),
    assignments: some(monthCategory),
    monthNotes: some(month),
  }),
  matching: z.object({
    accounts: some(id),
    groups: some(id),
    categories: some(id),
    payees: some(id),
    transactions: some(id, 20_000),
    scheduled: some(id),
    assignments: some(monthCategory),
    monthNotes: some(month),
  }),
  totals: z.object({
    planMonths: some(shape.planMonth),
    categoryMonths: some(shape.categoryMonth, 30_000),
    removedCategoryMonths: some(monthCategory, 30_000),
    lastMonth: month.optional(),
  }),
  /** With the last request: YNAB's figures now, and what the whole update changed, for the activity list. */
  finish: z
    .object({
      ynabPlanId: id,
      ynabPlanName: z.string().trim().min(1).max(200),
      figures: shape.figures,
      /** YNAB's count of the changes to its plan. An app from before Allot kept it doesn't send it. */
      serverKnowledge: z.number().int().optional(),
      counts: z.object({
        added: z.number().int().min(0),
        changed: z.number().int().min(0),
        removed: z.number().int().min(0),
        other: z.number().int().min(0),
      }),
    })
    .nullable(),
});
export type UpdateInput = z.infer<typeof updateInput>;

const NOT_IN_PLAN = "Something in the update points outside the plan. Update again.";

export async function applyUpdate(ctx: ImportContext, input: UpdateInput) {
  const { db, plan, user } = ctx;
  const planId = plan.id;
  const now = ctx.now ?? Date.now();
  const current = await following(db, planId);
  if (input.finish && current.ynabPlanId !== input.finish.ynabPlanId) {
    throw conflict(
      "other_ynab_plan",
      `${plan.name} follows ${current.ynabPlanName}, not ${input.finish.ynabPlanName}.`,
    );
  }
  if ((await planRevision(db, planId)) !== input.revision) throw planChanged(plan);
  refuseWhenUsedUp(await importAllowance(db, plan.householdId, now), now);
  await check(db, planId, input);

  const ids = (rows: readonly { id: string }[]) => rows.map((r) => r.id);
  const among = (column: SQLiteColumn, values: readonly string[]) =>
    sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(values)}))`;
  const stamp = { createdAt: now, updatedAt: now };
  /** Adds rows, or gives the ones already there YNAB's values for `columns`. */
  const put = <T extends SQLiteTable & { id: SQLiteColumn }>(table: T, rows: T["$inferInsert"][], columns: string[]) =>
    inserts(db, table, rows, { target: [table.id], columns: [...columns, "updatedAt"] });
  /** Marks rows as they are in YNAB again. */
  const mark = (table: Marked, values: readonly string[], column: SQLiteColumn = table.id) =>
    values.length === 0
      ? []
      : [
          db
            .update(table)
            .set({ updatedAt: now })
            .where(and(eq(table.planId, planId), among(column, values))),
        ];
  const markDeleted = (
    table: typeof s.categoryGroups | typeof s.categories | typeof s.transactions | typeof s.scheduledTransactions,
    values: readonly string[],
  ) =>
    values.length === 0
      ? []
      : [
          db
            .update(table)
            .set({ deletedAt: now, updatedAt: now })
            .where(and(eq(table.planId, planId), among(table.id, values))),
        ];
  const atMonthCategory = (
    table: typeof s.assignments | typeof s.categoryMonths,
    rows: readonly { month: string; categoryId: string }[],
  ) =>
    and(
      eq(table.planId, planId),
      sql`(${table.month}, ${table.categoryId}) IN (SELECT value ->> 0, value ->> 1 FROM json_each(${JSON.stringify(rows.map((r) => [r.month, r.categoryId]))}))`,
    );

  const { removed, matching, totals } = input;
  const transactionIds = ids(input.transactions);
  const lines = input.transactions.flatMap((t) =>
    t.lines.map((l) => ({ ...l, transactionId: t.id, planId, ...stamp })),
  );
  const oldLines = and(
    checked(s.transactionLines.planId, planId),
    among(s.transactionLines.transactionId, transactionIds),
    sql`NOT ${among(s.transactionLines.id, ids(lines))}`,
  );
  const removedTransactions = [...removed.transactions];
  const scheduledIds = ids(input.scheduled);
  const stamps = JSON.stringify([...(JSON.parse(current.stamps) as number[]), now]);

  const statements: BatchItem<"sqlite">[] = [
    db.insert(s.planRevisions).values({ planId, revision: input.revision + 1, createdAt: now }),
    db
      .delete(s.planRevisions)
      .where(and(eq(s.planRevisions.planId, planId), sql`${s.planRevisions.revision} <= ${input.revision}`)),
    ...put(
      s.accounts,
      input.accounts.map((a) => ({ ...a, planId, ...stamp })),
      ["name", "closed", "sort", "ynabId"],
    ),
    ...put(
      s.categoryGroups,
      input.groups.map((g) => ({ ...g, planId, deletedAt: null, ...stamp })),
      ["name", "sort", "hidden", "deletedAt"],
    ),
    ...put(
      s.categories,
      input.categories.map((c) => ({ ...c, planId, deletedAt: null, ...stamp })),
      ["name", "groupId", "sort", "hidden", "deletedAt", "ynabId"],
    ),
    // Names are unique, and two payees can swap theirs: renamed ones give up the old name first.
    ...(input.payees.length > 0
      ? [
          db
            .update(s.payees)
            .set({ name: sql`${s.payees.id} || ' ' || ${s.payees.name}` })
            .where(and(eq(s.payees.planId, planId), among(s.payees.id, ids(input.payees)))),
        ]
      : []),
    ...put(
      s.payees,
      input.payees.map((p) => ({ ...p, planId, ...stamp })),
      ["name", "ynabId"],
    ),
    ...put(
      s.transactions,
      input.transactions.map(({ lines: _lines, ...t }) => ({
        ...t,
        planId,
        status: "posted" as const,
        source: "ynab" as const,
        createdBy: user.id,
        deletedAt: null,
        ...stamp,
      })),
      [
        "accountId",
        "date",
        "amount",
        "payeeId",
        "payeeRaw",
        "memo",
        "cleared",
        "needsReview",
        "transferTransactionId",
        "deletedAt",
      ],
    ),
    ...(transactionIds.length + removedTransactions.length > 0
      ? [
          // A shared line that's gone, or is now in a transfer or a tracking account, stops being shared. Ones on a tab
          // were refused above.
          // The `+` is what `checked` does: without it, this reads every line of the plan.
          db.delete(s.sharedItems).where(sql`${s.sharedItems.lineId} IN (
            SELECT l.id FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id JOIN accounts a ON a.id = t.account_id
            WHERE +l.plan_id = ${planId} AND (l.transaction_id IN (SELECT value FROM json_each(${JSON.stringify(removedTransactions)}))
              OR l.transaction_id IN (SELECT value FROM json_each(${JSON.stringify(transactionIds)}))
                AND (l.id NOT IN (SELECT value FROM json_each(${JSON.stringify(ids(lines))})) OR t.transfer_transaction_id IS NOT NULL OR a.on_budget = 0)))`),
          db.delete(s.transactionLines).where(oldLines),
        ]
      : []),
    ...put(s.transactionLines, lines, ["transactionId", "categoryId", "amount", "memo", "month"]),
    ...(lines.length > 0 ? sharedLinesFollow(db, ids(lines), now) : []),
    ...markDeleted(s.transactions, removedTransactions),
    ...put(
      s.scheduledTransactions,
      input.scheduled.map(({ lines: _lines, ...t }) => ({
        ...t,
        planId,
        createdBy: user.id,
        deletedAt: null,
        ...stamp,
      })),
      [
        "accountId",
        "transferAccountId",
        "frequency",
        "firstDate",
        "nextDate",
        "amount",
        "payeeId",
        "memo",
        "deletedAt",
      ],
    ),
    ...(scheduledIds.length > 0
      ? [
          db
            .delete(s.scheduledTransactionLines)
            .where(
              and(
                eq(s.scheduledTransactionLines.planId, planId),
                among(s.scheduledTransactionLines.scheduledId, scheduledIds),
              ),
            ),
        ]
      : []),
    ...inserts(
      db,
      s.scheduledTransactionLines,
      input.scheduled.flatMap((t) => t.lines.map((l) => ({ ...l, scheduledId: t.id, planId, ...stamp }))),
    ),
    ...markDeleted(s.scheduledTransactions, removed.scheduled),
    ...inserts(
      db,
      s.assignments,
      input.assignments.map((a) => ({ ...a, planId, ...stamp })),
      {
        target: [s.assignments.planId, s.assignments.month, s.assignments.categoryId],
        columns: ["amount", "updatedAt"],
      },
    ),
    ...(removed.assignments.length > 0
      ? [db.delete(s.assignments).where(atMonthCategory(s.assignments, removed.assignments))]
      : []),
    ...inserts(
      db,
      s.monthNotes,
      input.monthNotes.map((n) => ({ ...n, planId, ...stamp })),
      { target: [s.monthNotes.planId, s.monthNotes.month], columns: ["notes", "updatedAt"] },
    ),
    ...(removed.monthNotes.length > 0
      ? [
          db
            .delete(s.monthNotes)
            .where(and(eq(s.monthNotes.planId, planId), inArray(s.monthNotes.month, removed.monthNotes))),
        ]
      : []),
    ...markDeleted(s.categories, removed.categories),
    ...markDeleted(s.categoryGroups, removed.groups),

    ...mark(s.accounts, matching.accounts),
    ...mark(s.categoryGroups, matching.groups),
    ...mark(s.categories, matching.categories),
    ...mark(s.payees, matching.payees),
    ...mark(s.transactions, matching.transactions),
    ...mark(s.transactionLines, matching.transactions, s.transactionLines.transactionId),
    ...mark(s.scheduledTransactions, matching.scheduled),
    ...mark(s.scheduledTransactionLines, matching.scheduled, s.scheduledTransactionLines.scheduledId),
    ...(matching.assignments.length > 0
      ? [db.update(s.assignments).set({ updatedAt: now }).where(atMonthCategory(s.assignments, matching.assignments))]
      : []),
    ...(matching.monthNotes.length > 0
      ? [
          db
            .update(s.monthNotes)
            .set({ updatedAt: now })
            .where(and(eq(s.monthNotes.planId, planId), among(s.monthNotes.month, matching.monthNotes))),
        ]
      : []),

    ...inserts(
      db,
      s.planMonths,
      totals.planMonths.map((r) => ({ ...r, planId })),
      {
        target: [s.planMonths.planId, s.planMonths.month],
        columns: [
          "income",
          "uncategorised",
          "uncategorisedAvailable",
          "uncategorisedCount",
          "assigned",
          "overspentIn",
          "fundsToDate",
        ],
      },
    ),
    ...inserts(
      db,
      s.categoryMonths,
      totals.categoryMonths.map((r) => ({ ...r, planId })),
      {
        target: [s.categoryMonths.planId, s.categoryMonths.month, s.categoryMonths.categoryId],
        columns: ["assigned", "activity", "available", "overspent"],
      },
    ),
    ...(totals.removedCategoryMonths.length > 0
      ? [db.delete(s.categoryMonths).where(atMonthCategory(s.categoryMonths, totals.removedCategoryMonths))]
      : []),
    ...(totals.lastMonth ? laterMonthsRemoved(db, planId, totals.lastMonth) : []),
    // These read the whole plan several times over, so an update that found nothing to change goes without.
    ...(changesPlan(input)
      ? [
          accountTotalsStatement(db, planId),
          // Writes a row D1 refuses, which undoes the whole batch, when the totals or a transfer don't add up.
          ...[...totalsQueries(planId), unpairedTransfers(planId)].map((query) =>
            db.insert(s.importUsage).select(sql`SELECT NULL, 0 WHERE (${query}) > 0`),
          ),
        ]
      : []),

    db
      .update(s.ynabImports)
      .set({
        stamps,
        ...(input.finish
          ? {
              figures: input.finish.figures,
              ynabPlanName: input.finish.ynabPlanName,
              ynabPlanId: input.finish.ynabPlanId,
              lastUpdateAt: now,
              serverKnowledge: input.finish.serverKnowledge ?? null,
            }
          : {}),
      })
      .where(eq(s.ynabImports.planId, planId)),
  ];

  const summary = input.finish ? summaryOf(input.finish.counts) : null;
  if (summary) {
    statements.push(
      db.insert(s.activityLog).values({
        id: newId(now),
        householdId: plan.householdId,
        planId,
        actorUserId: user.id,
        at: now,
        action: "import.ynab.update",
        summary,
        undo: { changes: [] },
        undoable: false,
      }),
    );
  }
  let rowsWritten: number;
  try {
    rowsWritten = await runBatch(db, statements);
  } catch (err) {
    if (isConstraint(err, "import_usage"))
      throw invalid(
        "import_totals",
        "The update doesn't add up to what Allot has, so nothing was changed. Update again.",
      );
    throw err;
  }
  await countRows(db, rowsWritten, now);
  return { revision: input.revision + 1, rowsWritten, summary };
}

/** Whether an update changes any row's content. `matching` only marks rows as being the same as in YNAB. */
function changesPlan({ removed, totals, ...input }: UpdateInput): boolean {
  const { accounts, groups, categories, payees, transactions, scheduled, assignments, monthNotes } = input;
  const rows = [
    accounts,
    groups,
    categories,
    payees,
    transactions,
    scheduled,
    assignments,
    monthNotes,
    ...Object.values(removed),
    ...Object.values(totals),
  ];
  return rows.some((list) => list.length > 0);
}

type Marked =
  | typeof s.accounts
  | typeof s.categoryGroups
  | typeof s.categories
  | typeof s.payees
  | typeof s.transactions
  | typeof s.transactionLines
  | typeof s.scheduledTransactions
  | typeof s.scheduledTransactionLines;

const planChanged = (plan: s.Plan) =>
  conflict("import_changed", `${plan.name} was changed while it was updating from YNAB. Update again.`);

/** "Updated from YNAB: 12 transactions added, 3 changed and 1 removed". Null when nothing changed. */
function summaryOf(counts: { added: number; changed: number; removed: number; other: number }): string | null {
  const parts = (["added", "changed", "removed"] as const)
    .filter((k) => counts[k] > 0)
    .map(
      (k, i) =>
        `${counts[k].toLocaleString("en-CA")}${i === 0 ? (counts[k] === 1 ? " transaction" : " transactions") : ""} ${k}`,
    );
  if (parts.length === 0) return counts.other > 0 ? "Updated the plan from YNAB, with no transactions changed" : null;
  return `Updated from YNAB: ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`}`;
}

/** Shared lines not yet on a tab follow their line's new amount and date, as when it's changed in Allot (`sharedItems.ts`). */
function sharedLinesFollow(db: Db, lineIds: string[], now: number): BatchItem<"sqlite">[] {
  const mine = sql`${s.sharedItems.lineId} IN (SELECT value FROM json_each(${JSON.stringify(lineIds)}))`;
  const cost = sql`(SELECT -l.amount FROM transaction_lines l WHERE l.id = ${s.sharedItems.lineId})`;
  return [
    db.delete(s.sharedItems).where(sql`${mine} AND ${cost} = 0`),
    db
      .update(s.sharedItems)
      .set({
        sharedAmount: sql`CASE WHEN ${s.sharedItems.sharedAmount} = ${s.sharedItems.originalAmount} OR sign(${s.sharedItems.sharedAmount}) <> sign(${cost}) OR abs(${s.sharedItems.sharedAmount}) > abs(${cost}) THEN ${cost} ELSE ${s.sharedItems.sharedAmount} END`,
        originalAmount: cost,
        date: sql`(SELECT t.date FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id WHERE l.id = ${s.sharedItems.lineId})`,
        description: sql`(SELECT coalesce(p.name, t.memo, '') FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id LEFT JOIN payees p ON p.id = t.payee_id WHERE l.id = ${s.sharedItems.lineId})`,
        updatedAt: now,
      })
      .where(mine),
  ];
}

/** Transfers in the plan whose other side is missing, deleted, or points elsewhere. */
const unpairedTransfers = (planId: string) => sql`
  SELECT count(*) FROM transactions t LEFT JOIN transactions o ON o.id = t.transfer_transaction_id
  WHERE t.plan_id = ${planId} AND t.deleted_at IS NULL AND t.transfer_transaction_id IS NOT NULL
    AND (o.id IS NULL OR o.deleted_at IS NOT NULL OR o.transfer_transaction_id IS NOT t.id OR o.amount <> -t.amount)`;

/** Every row is whole and points inside this plan. */
async function check(db: Db, planId: string, input: UpdateInput) {
  for (const rows of [
    input.accounts,
    input.groups,
    input.categories,
    input.payees,
    input.transactions,
    input.scheduled,
  ])
    unique(rows.map((r) => r.id));
  unique([...input.transactions, ...input.scheduled].flatMap((t) => t.lines.map((l) => l.id)));
  const sent = <T extends { id: string }>(rows: readonly T[]) => new Set(rows.map((r) => r.id));
  const accounts = sent(input.accounts);
  const categories = sent(input.categories);
  const payees = sent(input.payees);
  const groups = sent(input.groups);
  const outside = (set: ReadonlySet<string>, ids: (string | null)[]) =>
    ids.filter((x): x is string => x !== null && !set.has(x));

  for (const t of input.transactions) {
    const where = `${t.date}, ${t.amount} cents`;
    checkLines(t.amount, t.lines, where);
    if (t.transferTransactionId === t.id)
      throw invalid("import_transfer_to_itself", `A transfer on ${where} points at itself.`);
    if (t.lines.some((l) => l.month !== monthOf(t.date)))
      throw invalid("import_line_month", `A line on ${where} is in another month.`);
  }
  for (const t of input.scheduled) checkLines(t.amount, t.lines, `${t.nextDate}, ${t.amount} cents`);

  const rows = [...input.transactions, ...input.scheduled];
  const accountIds = outside(accounts, [
    ...rows.map((t) => t.accountId),
    ...input.scheduled.map((t) => t.transferAccountId),
  ]);
  const categoryIds = outside(categories, [
    ...rows.flatMap((t) => t.lines.map((l) => l.categoryId)),
    ...input.assignments.map((a) => a.categoryId),
    ...input.totals.categoryMonths.map((r) => r.categoryId),
  ]);
  const payeeIds = outside(
    payees,
    rows.map((t) => t.payeeId),
  );
  const refs = await references(db, planId, { accountIds, categoryIds, payeeIds });
  for (const x of accountIds) refs.account(x, "an update");
  for (const x of categoryIds) refs.category(x, "an update");
  for (const x of payeeIds) refs.payee(x, "an update");
  const groupIds = [
    ...new Set(
      outside(
        groups,
        input.categories.map((c) => c.groupId),
      ),
    ),
  ];

  // An ID that's another plan's row would leave that row alone, but point this plan's rows at it.
  const [bad] = await db.all<{ n: number }>(sql`
    SELECT (SELECT count(*) FROM accounts WHERE plan_id <> ${planId} AND id IN (SELECT value FROM json_each(${JSON.stringify([...accounts])})))
      + (SELECT count(*) FROM categories WHERE plan_id <> ${planId} AND id IN (SELECT value FROM json_each(${JSON.stringify([...categories])})))
      + (SELECT count(*) FROM payees WHERE plan_id <> ${planId} AND id IN (SELECT value FROM json_each(${JSON.stringify([...payees])})))
      + (SELECT count(*) FROM category_groups WHERE plan_id <> ${planId} AND id IN (SELECT value FROM json_each(${JSON.stringify([...groups, ...groupIds])})))
      + (SELECT count(*) FROM transactions WHERE plan_id <> ${planId} AND id IN (SELECT value FROM json_each(${JSON.stringify([...sent(input.transactions)])})))
      + (SELECT count(*) FROM transaction_lines WHERE plan_id <> ${planId} AND id IN (SELECT value FROM json_each(${JSON.stringify(input.transactions.flatMap((t) => t.lines.map((l) => l.id)))}))) AS n`);
  if (bad?.n) throw invalid("import_missing_row", NOT_IN_PLAN);

  const touched = [...input.transactions.map((t) => t.id), ...input.removed.transactions];
  if (touched.length > 0) {
    const [tab] = await db.all<{ n: number }>(sql`
      SELECT count(*) AS n FROM transaction_lines l JOIN shared_items i ON i.line_id = l.id AND i.tab_id IS NOT NULL
      WHERE l.transaction_id IN (SELECT value FROM json_each(${JSON.stringify(touched)}))`);
    if (tab?.n)
      throw conflict(
        "shared_on_tab",
        "A transaction in the update is shared and on a tab. Take it off the tab on the Settle up screen first.",
      );
  }
}
