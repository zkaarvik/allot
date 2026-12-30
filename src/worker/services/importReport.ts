/**
 * The YNAB import's report (technical design §10.5): Allot's figures and the ones YNAB gave, which the
 * browser compares with `verifyImport`; the transactions behind a difference; and the end of
 * following YNAB.
 *
 * A long history's figures are hundreds of kilobytes. Reading and comparing them would take more than
 * the 10 ms of CPU time a request has on Cloudflare's free plan, so D1 writes Allot's figures as JSON
 * and the Worker passes both on as text.
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import * as s from "../../db/schema";
import { todayIn } from "../../domain/months";
import { householdTimeZone } from "./settings";
import type { Db } from "../env";
import { conflict, notFound } from "./errors";
import type { ImportContext } from "./importYnab";
import { newId, planRevision } from "./write";

export interface ImportStatus {
  ynabPlanName: string;
  ynabPlanId: string | null;
  /** When it last caught up with YNAB: the import, or the last update since. */
  updatedAt: number;
  importedAt: number;
  importedBy: string | null;
  acceptedAt: number | null;
  acceptedBy: string | null;
  /** The last day of YNAB's data, once the plan has stopped following it. */
  cutOverDate: string | null;
}

/** The plan's import, without YNAB's figures. Null when the plan has none. */
export async function importStatus(db: Db, planId: string): Promise<ImportStatus | null> {
  const [row] = await db
    .select({
      ynabPlanName: s.ynabImports.ynabPlanName,
      ynabPlanId: s.ynabImports.ynabPlanId,
      updatedAt: sql<number>`coalesce(${s.ynabImports.lastUpdateAt}, ${s.ynabImports.importedAt})`,
      importedAt: s.ynabImports.importedAt,
      importedBy: sql<string | null>`(SELECT name FROM users WHERE id = ${s.ynabImports.importedBy})`,
      acceptedAt: s.ynabImports.acceptedAt,
      acceptedBy: sql<string | null>`(SELECT name FROM users WHERE id = ${s.ynabImports.acceptedBy})`,
      cutOverDate: s.ynabImports.cutOverDate,
    })
    .from(s.ynabImports)
    .where(eq(s.ynabImports.planId, planId));
  return row ?? null;
}

/** The plan's unfinished import: how far it is, and who started it. */
export async function unfinishedUpload(db: Db, planId: string) {
  const [row] = await db
    .select({
      uploadId: s.ynabUploads.uploadId,
      ynabPlanName: s.ynabUploads.ynabPlanName,
      position: s.ynabUploads.position,
      total: s.ynabUploads.total,
      startedAt: s.ynabUploads.startedAt,
      startedBy: sql<string | null>`(SELECT name FROM users WHERE id = ${s.ynabUploads.startedBy})`,
    })
    .from(s.ynabUploads)
    .where(eq(s.ynabUploads.planId, planId));
  return row ?? null;
}

/**
 * Both sets of figures as one JSON text: `{"revision":…,"ynab":…,"allot":…}`, which the browser reads with
 * `readFigures` (`domain/ynab/figuresText.ts`). `revision` is the plan's when they were read.
 */
export async function importFigures(db: Db, planId: string): Promise<string> {
  const revision = await planRevision(db, planId);
  const [row] = await db
    .select({ figures: s.ynabImports.figures })
    .from(s.ynabImports)
    .where(eq(s.ynabImports.planId, planId));
  if (!row) throw noImport();
  /** One array of rows from several texts, each `[row,row,…]`: D1's values are at most 2 MB, so a long list comes a year at a time. */
  const list = (parts: { rows: string }[]) =>
    `[${parts
      .map((p) => p.rows.slice(1, -1))
      .filter(Boolean)
      .join(",")}]`;
  const read = async (query: ReturnType<typeof sql>) => list(await db.all<{ rows: string }>(query));

  const accounts = await read(sql`
    SELECT json_group_array(json_array(id, balance, cleared)) AS rows FROM (
      SELECT a.id, coalesce(sum(t.amount), 0) AS balance, coalesce(sum(CASE WHEN t.cleared <> 'uncleared' THEN t.amount END), 0) AS cleared
      FROM accounts a LEFT JOIN transactions t ON t.account_id = a.id AND t.deleted_at IS NULL
      WHERE a.plan_id = ${planId} GROUP BY a.id)`);
  const categoryMonths = await read(sql`
    SELECT json_group_array(json_array(month, category_id, assigned, activity, available)) AS rows
    FROM category_months WHERE plan_id = ${planId} GROUP BY substr(month, 1, 4)`);
  const planMonths = await read(sql`
    SELECT json_group_array(json_array(month, assigned, funds_to_date, uncategorised_available)) AS rows FROM plan_months WHERE plan_id = ${planId}`);
  // Each budget card's change in balance each month, and its lines with no category (not transfers between budget accounts).
  // CROSS JOIN keeps this order, so only the cards' transactions are read, not the whole plan's.
  const cardMonths = await read(sql`
    SELECT json_group_array(json_array(account_id, month, change, uncategorised)) AS rows FROM (
      SELECT t.account_id, l.month, sum(l.amount) AS change,
        coalesce(sum(CASE WHEN l.category_id IS NULL AND coalesce(oa.on_budget, 0) = 0 THEN l.amount END), 0) AS uncategorised
      FROM accounts a
      CROSS JOIN transactions t ON t.account_id = a.id
      CROSS JOIN transaction_lines l ON l.transaction_id = t.id
      LEFT JOIN transactions o ON o.id = t.transfer_transaction_id
      LEFT JOIN accounts oa ON oa.id = o.account_id
      WHERE a.plan_id = ${planId} AND t.deleted_at IS NULL AND a.kind = 'credit_card' AND a.on_budget = 1
      GROUP BY t.account_id, l.month)`);
  return `{"revision":${revision},"ynab":${row.figures},"allot":{"accounts":${accounts},"categoryMonths":${categoryMonths},"planMonths":${planMonths},"cardMonths":${cardMonths}}}`;
}

const noImport = () => notFound("import_not_found", "This plan has no YNAB import to check.");

/** The import, with its accounts and category names, to go with its figures. */
export async function importReport(db: Db, planId: string) {
  const status = await importStatus(db, planId);
  if (!status) throw noImport();
  const accounts = await db
    .select({ id: s.accounts.id, name: s.accounts.name, kind: s.accounts.kind, onBudget: s.accounts.onBudget })
    .from(s.accounts)
    .where(eq(s.accounts.planId, planId));
  const categories = await db
    .select({ id: s.categories.id, name: s.categories.name })
    .from(s.categories)
    .where(eq(s.categories.planId, planId));
  return { status, accounts, categories };
}

/** At most this many lines are listed for one difference. */
export const REPORT_LINES_LIMIT = 200;

/**
 * The transactions behind a difference: a category's lines in a month, or for "Waiting for a job" the
 * month's income and lines that need a category: in budget accounts, and not transfers between two of them.
 */
export async function reportTransactions(db: Db, planId: string, query: { month: string; categoryId?: string }) {
  const otherSide = alias(s.transactions, "other_side");
  const otherAccount = alias(s.accounts, "other_account");
  const where = query.categoryId
    ? and(
        eq(s.transactionLines.planId, planId),
        eq(s.transactionLines.month, query.month),
        eq(s.transactionLines.categoryId, query.categoryId),
      )
    : and(
        eq(s.transactionLines.planId, planId),
        eq(s.transactionLines.month, query.month),
        eq(s.accounts.onBudget, true),
        sql`(${s.transactionLines.categoryId} IS NULL AND coalesce(${otherAccount.onBudget}, 0) = 0 OR ${s.categories.role} = 'income')`,
      );
  const rows = await db
    .select({
      id: s.transactionLines.id,
      transactionId: s.transactions.id,
      accountId: s.transactions.accountId,
      account: s.accounts.name,
      date: s.transactions.date,
      payee: s.payees.name,
      memo: sql<string | null>`coalesce(${s.transactionLines.memo}, ${s.transactions.memo})`,
      category: s.categories.name,
      amount: s.transactionLines.amount,
    })
    .from(s.transactionLines)
    .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
    .innerJoin(s.accounts, eq(s.accounts.id, s.transactions.accountId))
    .leftJoin(otherSide, eq(otherSide.id, s.transactions.transferTransactionId))
    .leftJoin(otherAccount, eq(otherAccount.id, otherSide.accountId))
    .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
    .leftJoin(s.categories, eq(s.categories.id, s.transactionLines.categoryId))
    .where(and(where, isNull(s.transactions.deletedAt)))
    .orderBy(asc(s.transactions.date), asc(s.transactions.id))
    .limit(REPORT_LINES_LIMIT + 1);
  return { lines: rows.slice(0, REPORT_LINES_LIMIT), more: rows.length > REPORT_LINES_LIMIT };
}

/**
 * Stops following YNAB (technical design §10.7): Allot is on its own from here. The day of the last update
 * is where YNAB's data ends and banks take over (§9.7). The browser counted the figures that differ, so
 * this checks that the plan hasn't changed since the ones it compared were read.
 */
export async function stopFollowing(ctx: ImportContext, input: { revision: number; differences: number }) {
  const { db, plan, user } = ctx;
  const now = ctx.now ?? Date.now();
  const status = await importStatus(db, plan.id);
  if (!status) throw notFound("import_not_found", "This plan doesn't follow YNAB.");
  if (status.acceptedAt !== null) throw conflict("import_accepted", "This plan has already stopped following YNAB.");
  if ((await planRevision(db, plan.id)) !== input.revision) {
    throw conflict(
      "import_changed",
      `${plan.name} has changed since it was compared with YNAB. Look over the figures again first.`,
    );
  }

  const activityId = newId(now);
  const n = input.differences;
  const summary = `Stopped following YNAB, ${n === 0 ? "with every figure matching" : `with ${n === 1 ? "1 figure" : `${n} figures`} different from YNAB's`}`;
  await db.batch([
    db
      .update(s.ynabImports)
      .set({
        acceptedAt: now,
        acceptedBy: user.id,
        cutOverDate: todayIn(await householdTimeZone(db, plan.householdId), status.updatedAt),
      })
      .where(eq(s.ynabImports.planId, plan.id)),
    db.insert(s.activityLog).values({
      id: activityId,
      householdId: plan.householdId,
      planId: plan.id,
      actorUserId: user.id,
      at: now,
      action: "import.ynab.accept",
      summary,
      undo: { changes: [] },
      undoable: false,
    }),
  ]);
  return { activityId, summary, status: await importStatus(db, plan.id) };
}
