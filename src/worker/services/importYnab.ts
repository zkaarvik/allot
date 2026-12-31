/**
 * The YNAB import's writes (technical design §10.2, §10.4). The browser reads and maps the plan
 * (`domain/ynab/map.ts`), works out its monthly totals and sends the rows here in stages:
 *
 *   start → clear → accounts → groups and categories → payees → transactions with lines → scheduled →
 *   assigned → monthly totals → finish
 *
 * An import replaces everything in the plan, so it's cleared first. `ynab_uploads` holds which request
 * comes next, moved on in the same batch that stores one, so an upload that stops carries on exactly
 * where it was, even days later: on Cloudflare's free plan a long history takes more than a day, and
 * `IMPORT_ROWS_PER_DAY` stops it before the daily limit would stop all of Allot. Until it finishes,
 * nothing else can change the plan (`planRevision` in `write.ts`).
 *
 * The free plan also gives each request 10 ms of CPU time. So the Worker checks each batch and hands D1
 * its rows as one JSON value for each table, and the checks at `finish` are queries D1 runs.
 *
 * Batches don't go through `runWrite`: they aren't changes anyone undoes one at a time.
 */
import { and, count, eq, getTableColumns, is, isNotNull, isNull, ne, SQL, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import * as s from "../../db/schema";
import { currencyName } from "../../domain/currency";
import { IMPORT_LIMITS, NOTES_MAX } from "../../domain/limits";
import { monthOf } from "../../domain/months";
import { BATCH_SIZES, type ExpectedCounts, IMPORT_ROWS_PER_DAY } from "../../domain/ynab/batches";
import { among, checked } from "../chunks";
import { nextUtcDay } from "../dailyLimit";
import type { Db } from "../env";
import { conflict, invalid, ServiceError } from "./errors";
import { accountTotalsStatement } from "./totals";
import { newId } from "./write";

// ——— Input ———

const id = z.string().min(1).max(64);
const cents = z.number().int().refine(Number.isSafeInteger, "must be a whole number of cents");
const date = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "must look like 2026-12-13");
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "must look like 2026-12");
const name = z.string().trim().min(1).max(IMPORT_LIMITS.name);
const memo = z.string().max(IMPORT_LIMITS.memo).nullable();
const sort = z.number().int().min(-1_000_000).max(1_000_000);

/** Groups and month notes come with the first batch of categories and assigned amounts. */
const LIMITS = { ...BATCH_SIZES, groups: 500, monthNotes: 500 } as const;

const account = z.object({
  id,
  ynabId: id,
  name,
  kind: z.enum(s.accountKinds),
  onBudget: z.boolean(),
  closed: z.boolean(),
  sort,
});
export const importAccountsInput = z.object({
  accounts: z.array(account).min(1).max(LIMITS.accounts),
});

const group = z.object({ id, name, sort, hidden: z.boolean(), system: z.enum(["income"]).nullable() });
const category = z.object({
  id,
  ynabId: id.nullable(),
  groupId: id,
  name,
  role: z.enum(s.categoryRoles),
  sort,
  hidden: z.boolean(),
});
export const importCategoriesInput = z.object({
  groups: z.array(group).max(LIMITS.groups),
  categories: z.array(category).max(LIMITS.categories),
});

export const importPayeesInput = z.object({
  payees: z
    .array(z.object({ id, ynabId: id, name }))
    .min(1)
    .max(LIMITS.payees),
});

const line = z.object({ id, categoryId: id.nullable(), amount: cents, memo });

const transaction = z.object({
  id,
  accountId: id,
  date,
  amount: cents,
  payeeId: id.nullable(),
  payeeRaw: z.string().max(IMPORT_LIMITS.payeeRaw).nullable(),
  memo,
  cleared: z.enum(["uncleared", "cleared", "reconciled"]),
  needsReview: z.boolean(),
  transferTransactionId: id.nullable(),
  lines: z.array(line.extend({ month })).min(1).max(IMPORT_LIMITS.lines),
});
export const importTransactionsInput = z.object({
  transactions: z.array(transaction).min(1).max(LIMITS.transactions),
});

const scheduledTransaction = z.object({
  id,
  ynabId: id,
  accountId: id,
  transferAccountId: id.nullable(),
  frequency: z.enum(s.scheduleFrequencies),
  firstDate: date,
  nextDate: date,
  amount: cents,
  payeeId: id.nullable(),
  memo,
  lines: z.array(line).min(1).max(IMPORT_LIMITS.lines),
});
export const importScheduledInput = z.object({
  scheduled: z.array(scheduledTransaction).min(1).max(LIMITS.scheduled),
});

const assignment = z.object({ month, categoryId: id, amount: cents });
const monthNote = z.object({ month, notes: z.string().trim().min(1).max(NOTES_MAX) });
export const importAssignmentsInput = z.object({
  assignments: z.array(assignment).max(LIMITS.assignments),
  /** YNAB's month notes. Few, so they come with the first batch of assignments. */
  monthNotes: z.array(monthNote).max(LIMITS.monthNotes).optional(),
});

const countsShape = {
  accounts: z.number().int().min(0),
  groups: z.number().int().min(0),
  categories: z.number().int().min(0),
  payees: z.number().int().min(0),
  transactions: z.number().int().min(0),
  lines: z.number().int().min(0),
  scheduled: z.number().int().min(0),
  scheduledLines: z.number().int().min(0),
  assignments: z.number().int().min(0),
  monthNotes: z.number().int().min(0),
};
/** Which upload a request belongs to, and its place in it: from 1, with `finish` one past the last. */
export const importStepInput = z.object({ upload: id, position: z.coerce.number().int().min(1) });
export type ImportStep = z.infer<typeof importStepInput>;

export const importStartInput = z.object({
  uploadId: id,
  ynabPlanName: name,
  ynabPlanId: id.optional(),
  /** How many requests there are before `finish`. 0 clears the plan and ends the import. */
  total: z.number().int().min(0).max(100_000),
  replaceOwnData: z.boolean().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
});

const planMonth = z.object({
  month,
  income: cents,
  uncategorised: cents,
  uncategorisedAvailable: cents,
  uncategorisedCount: z.number().int().min(0),
  assigned: cents,
  overspentIn: cents,
  fundsToDate: cents,
});
const categoryMonth = z.object({
  month,
  categoryId: id,
  assigned: cents,
  activity: cents,
  available: cents,
  overspent: cents,
});
export const importTotalsInput = z.object({
  planMonths: z.array(planMonth).max(LIMITS.totals),
  categoryMonths: z.array(categoryMonth).max(LIMITS.totals),
});

const importFigures = z.string().startsWith('{"v":1,').max(1_900_000);

export const importFinishInput = z.object({
  expected: z.object(countsShape),
  /** YNAB's own figures, packed by `packFigures` and kept as they are for the report. D1's largest row is 2 MB. */
  figures: importFigures,
  /** YNAB's count of the changes to its plan. An app from before Allot kept it doesn't send it. */
  serverKnowledge: z.number().int().optional(),
});

/** The shapes an update sends too (`followYnab.ts`). */
export const importShapes = {
  id,
  month,
  account,
  group,
  category,
  transaction,
  scheduledTransaction,
  assignment,
  monthNote,
  planMonth,
  categoryMonth,
  figures: importFigures,
};

export type ImportedCounts = ExpectedCounts;

export interface ImportContext {
  db: Db;
  user: s.User;
  plan: s.Plan;
  /** Unix milliseconds. Tests pass a fixed time. */
  now?: number;
}

/** Where the upload is after a request. */
export interface StepResult {
  /** The next request to send. Null once the import has ended. */
  position: number | null;
  /** D1's count of rows written, indexes included: the number Cloudflare's daily limit counts. */
  rowsWritten: number;
}

// ——— The upload's place, and the day's rows ———

const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

/** The day's limit in the household's settings: null when it's turned off. The rows are counted either way. */
const limitOf = (row: { importDailyLimit: boolean | null } | undefined) =>
  row?.importDailyLimit === false ? null : IMPORT_ROWS_PER_DAY;

/** The rows imports have written today, how many they may (null: no limit), and when the count starts again. */
export async function importAllowance(db: Db, householdId: string, now = Date.now()) {
  const [row] = await db
    .select({ importDailyLimit: s.households.importDailyLimit, used: s.importUsage.rowsWritten })
    .from(s.households)
    .leftJoin(s.importUsage, eq(s.importUsage.day, utcDay(now)))
    .where(eq(s.households.id, householdId));
  return { used: row?.used ?? 0, limit: limitOf(row), resumesAt: nextUtcDay(now) };
}

/** The plan's unfinished upload, checked to be the one the request belongs to. */
async function currentUpload(ctx: ImportContext, uploadId: string) {
  const now = ctx.now ?? Date.now();
  const [row] = await ctx.db
    .select({ upload: s.ynabUploads, used: s.importUsage.rowsWritten, importDailyLimit: s.households.importDailyLimit })
    .from(s.ynabUploads)
    .leftJoin(s.importUsage, eq(s.importUsage.day, utcDay(now)))
    .leftJoin(s.households, eq(s.households.id, ctx.plan.householdId))
    .where(eq(s.ynabUploads.planId, ctx.plan.id));
  if (row?.upload.uploadId !== uploadId) {
    throw conflict("import_replaced", `This import into ${ctx.plan.name} has ended, or another one has started since.`);
  }
  return { ...row.upload, allowance: { used: row.used ?? 0, limit: limitOf(row) } };
}

export function refuseWhenUsedUp({ used, limit }: { used: number; limit: number | null }, now: number) {
  if (limit === null || used < limit) return;
  throw conflict(
    "import_paused",
    "Allot has saved as much from YNAB as Cloudflare's free plan allows today. Try again tomorrow, or turn off the import limit in Settings.",
    { resumesAt: nextUtcDay(now) },
  );
}

interface Stamp {
  createdAt: number;
  updatedAt: number;
}

/**
 * Stores one request: its rows, and the upload's place, in one batch. A request that's already stored
 * (sent again after its answer was lost) writes nothing.
 */
async function storeStep(
  ctx: ImportContext,
  step: ImportStep,
  build: (stamp: Stamp) => Promise<BatchItem<"sqlite">[]>,
): Promise<StepResult> {
  const { db } = ctx;
  const now = ctx.now ?? Date.now();
  const upload = await currentUpload(ctx, step.upload);
  if (upload.position > step.position) return { position: upload.position, rowsWritten: 0 };
  if (upload.position < step.position || step.position > upload.total) {
    throw conflict("import_out_of_order", `The import is at step ${upload.position}, not ${step.position}.`, {
      position: upload.position,
    });
  }
  refuseWhenUsedUp(upload.allowance, now);
  const rowsWritten = await runBatch(db, [
    // Every row has the import's own time, so a later update can tell which were changed in Allot since (§10.6).
    ...(await build({ createdAt: upload.startedAt, updatedAt: upload.startedAt })),
    db
      .update(s.ynabUploads)
      .set({ position: step.position + 1 })
      .where(and(eq(s.ynabUploads.planId, ctx.plan.id), eq(s.ynabUploads.uploadId, step.upload))),
  ]);
  await countRows(db, rowsWritten, now);
  return { position: step.position + 1, rowsWritten };
}

export async function countRows(db: Db, rowsWritten: number, now: number) {
  await db
    .insert(s.importUsage)
    .values({ day: utcDay(now), rowsWritten })
    .onConflictDoUpdate({
      target: s.importUsage.day,
      set: { rowsWritten: sql`${s.importUsage.rowsWritten} + ${rowsWritten}` },
    });
}

// ——— Start ———

/** Rows in the plan that didn't come from YNAB. An import would remove them. */
export async function ownData(db: Db, planId: string) {
  const [accounts] = await db
    .select({ n: count() })
    .from(s.accounts)
    .where(and(eq(s.accounts.planId, planId), isNull(s.accounts.ynabId)));
  const [categories] = await db
    .select({ n: count() })
    .from(s.categories)
    // The income category is made by the app on first use; on its own it holds nothing.
    .where(and(eq(s.categories.planId, planId), isNull(s.categories.ynabId), eq(s.categories.role, "spending")));
  const [transactions] = await db
    .select({ n: count() })
    .from(s.transactions)
    .where(and(eq(s.transactions.planId, planId), ne(s.transactions.source, "ynab")));
  const [payees] = await db
    .select({ n: count() })
    .from(s.payees)
    .where(and(eq(s.payees.planId, planId), isNull(s.payees.ynabId)));
  const [scheduled] = await db
    .select({ n: count() })
    .from(s.scheduledTransactions)
    .where(and(eq(s.scheduledTransactions.planId, planId), isNull(s.scheduledTransactions.ynabId)));
  return {
    accounts: accounts?.n ?? 0,
    categories: categories?.n ?? 0,
    transactions: transactions?.n ?? 0,
    payees: payees?.n ?? 0,
    scheduled: scheduled?.n ?? 0,
  };
}

/**
 * Starts an import, or clears the plan and ends one (`total` 0). If the plan holds anything that didn't
 * come from YNAB, this refuses with the counts unless `replaceOwnData` is set: the Import page asks
 * first. Earlier activity stays listed but can no longer be undone, since the rows it would put back go.
 */
export async function startImport(ctx: ImportContext, input: z.infer<typeof importStartInput>): Promise<StepResult> {
  const { db, plan, user } = ctx;
  const planId = plan.id;
  const now = ctx.now ?? Date.now();
  // The browser maps the plan in this one's currency; a plan changed meanwhile would read every amount wrongly.
  if (input.currency !== undefined && input.currency !== plan.currency) {
    throw conflict(
      "import_currency",
      `${plan.name} is in ${currencyName(plan.currency)}, not ${currencyName(input.currency)}. Choose the YNAB plan again.`,
    );
  }
  const unfinished = await db.query.ynabUploads.findFirst({ where: eq(s.ynabUploads.planId, planId) });
  if (unfinished?.uploadId === input.uploadId) return { position: unfinished.position, rowsWritten: 0 };
  // An unfinished import holds only YNAB's rows, or what someone already agreed to replace.
  if (!unfinished) {
    if (!input.replaceOwnData) {
      const own = await ownData(db, planId);
      if (Object.values(own).some((n) => n > 0)) {
        throw conflict(
          "plan_has_own_data",
          `${plan.name} has accounts, categories or transactions that didn't come from YNAB. Importing replaces everything in the plan.`,
          own,
        );
      }
    }
    await refuseWhenShared(db, plan);
  }

  const upload = {
    uploadId: input.uploadId,
    ynabPlanName: input.ynabPlanName,
    ynabPlanId: input.ynabPlanId ?? null,
    position: 0,
    total: input.total,
    startedAt: now,
    startedBy: user.id,
  };
  const rowsWritten = await runBatch(db, [
    ...(await claimRevision(db, planId, now)),
    db
      .update(s.activityLog)
      .set({ undoable: false })
      .where(and(eq(s.activityLog.planId, planId), eq(s.activityLog.undoable, true))),
    db.delete(s.ynabImports).where(eq(s.ynabImports.planId, planId)),
    db
      .insert(s.ynabUploads)
      .values({ planId, ...upload })
      .onConflictDoUpdate({ target: s.ynabUploads.planId, set: upload }),
  ]);
  await countRows(db, rowsWritten, now);
  return { position: 0, rowsWritten };
}

/** Shared items and settlements point at the plan's transactions, for both people: clearing can't remove them. */
async function refuseWhenShared(db: Db, plan: s.Plan) {
  const [found] = await db
    .select({
      items: sql<number>`EXISTS (SELECT 1 FROM ${s.sharedItems} WHERE ${s.sharedItems.payerPlanId} = ${plan.id})`,
      legs: sql<number>`EXISTS (SELECT 1 FROM ${s.settlementLegs} WHERE ${s.settlementLegs.planId} = ${plan.id})`,
    })
    .from(s.plans)
    .where(eq(s.plans.id, plan.id));
  if (found?.items || found?.legs) {
    throw conflict(
      "plan_has_shared",
      `${plan.name} has shared expenses, which an import would remove for both people. Import into a new plan instead.`,
    );
  }
}

/** Transactions cleared in one request, so each stays short and the day's limit is checked between them. */
export const CLEAR_TRANSACTIONS = 2_000;

/** Clears part of the plan. Sent again until the position is 1, or null for an import that only clears. */
export async function clearForImport(ctx: ImportContext, uploadId: string): Promise<StepResult> {
  const { db, plan } = ctx;
  const planId = plan.id;
  const now = ctx.now ?? Date.now();
  const upload = await currentUpload(ctx, uploadId);
  if (upload.position > 0) return { position: upload.position, rowsWritten: 0 };
  refuseWhenUsedUp(upload.allowance, now);

  const some = await db.query.transactions.findFirst({
    columns: { id: true },
    where: eq(s.transactions.planId, planId),
  });
  if (some) {
    const next = sql`(SELECT id FROM transactions WHERE plan_id = ${planId} ORDER BY date, id LIMIT ${CLEAR_TRANSACTIONS})`;
    const rowsWritten = await runBatch(db, [
      db.delete(s.transactionLines).where(sql`${s.transactionLines.transactionId} IN ${next}`),
      db.delete(s.transactions).where(sql`${s.transactions.id} IN ${next}`),
    ]);
    await countRows(db, rowsWritten, now);
    return { position: 0, rowsWritten };
  }

  const accountIds = db.select({ id: s.accounts.id }).from(s.accounts).where(eq(s.accounts.planId, planId));
  const mine = and(eq(s.ynabUploads.planId, planId), eq(s.ynabUploads.uploadId, uploadId));
  const position = upload.total === 0 ? null : 1;
  const rowsWritten = await runBatch(db, [
    db.delete(s.scheduledTransactionLines).where(eq(s.scheduledTransactionLines.planId, planId)),
    db.delete(s.scheduledTransactions).where(eq(s.scheduledTransactions.planId, planId)),
    db.delete(s.assignments).where(eq(s.assignments.planId, planId)),
    db.delete(s.categoryMonths).where(eq(s.categoryMonths.planId, planId)),
    db.delete(s.planMonths).where(eq(s.planMonths.planId, planId)),
    db.delete(s.monthNotes).where(eq(s.monthNotes.planId, planId)),
    // Bank connections and their accounts stay; the accounts they fed are replaced, so they're linked again.
    db.delete(s.accountSources).where(sql`${s.accountSources.accountId} IN ${accountIds}`),
    // Remembered names and shared categories point at the payees and categories being replaced; they're set again after.
    db.delete(s.payeeNames).where(eq(s.payeeNames.planId, planId)),
    db.delete(s.sharedCategoryMappings).where(eq(s.sharedCategoryMappings.planId, planId)),
    db.delete(s.categories).where(eq(s.categories.planId, planId)),
    db.delete(s.categoryGroups).where(eq(s.categoryGroups.planId, planId)),
    db.delete(s.payees).where(eq(s.payees.planId, planId)),
    db.delete(s.accounts).where(eq(s.accounts.planId, planId)),
    position === null ? db.delete(s.ynabUploads).where(mine) : db.update(s.ynabUploads).set({ position }).where(mine),
  ]);
  await countRows(db, rowsWritten, now);
  return { position, rowsWritten };
}

/** Requests to `clear` for one plan in a run of the cron, 2,000 transactions each: well past the day's rows. */
const CLEARS_A_RUN = 25;

/**
 * Finishes emptying plans whose import was stopped (`total` 0). Deleting counts towards the day's rows too, so
 * after an import that used them up it has to wait, and nobody should have to come back for it. An import that's
 * only waiting to carry on is left alone: a browser has its data.
 */
export async function finishClearing(env: Pick<Env, "DB">, now = Date.now()) {
  const db = drizzle(env.DB, { schema: s });
  const stopped = await db
    .select({ uploadId: s.ynabUploads.uploadId, plan: s.plans, user: s.users })
    .from(s.ynabUploads)
    .innerJoin(s.plans, eq(s.plans.id, s.ynabUploads.planId))
    .innerJoin(s.users, eq(s.users.id, s.ynabUploads.startedBy))
    .where(eq(s.ynabUploads.total, 0));
  const result = { emptied: 0, waiting: 0, failed: 0 };
  for (const { uploadId, plan, user } of stopped) {
    try {
      let position: number | null = 0;
      for (let i = 0; i < CLEARS_A_RUN && position !== null; i++)
        ({ position } = await clearForImport({ db, plan, user, now }, uploadId));
      if (position === null) result.emptied++;
      else result.waiting++;
    } catch (error) {
      if (error instanceof ServiceError && error.code === "import_paused") result.waiting++;
      else {
        result.failed++;
        console.error("Emptying a plan after a stopped import failed", error);
      }
    }
  }
  if (stopped.length > 0) console.log(JSON.stringify({ stoppedImports: result }));
  return result;
}

// ——— Batches ———

export const importAccounts = (ctx: ImportContext, step: ImportStep, input: z.infer<typeof importAccountsInput>) =>
  storeStep(ctx, step, async (stamp) => {
    const planId = ctx.plan.id;
    unique(input.accounts.map((a) => a.id));
    const rows = input.accounts.map((a): typeof s.accounts.$inferInsert => ({
      id: a.id,
      planId,
      name: a.name,
      kind: a.kind,
      onBudget: a.onBudget,
      closed: a.closed,
      sort: a.sort,
      ynabId: a.ynabId,
      ...stamp,
    }));
    return inserts(ctx.db, s.accounts, rows);
  });

export const importCategories = (ctx: ImportContext, step: ImportStep, input: z.infer<typeof importCategoriesInput>) =>
  storeStep(ctx, step, async (stamp) => {
    const { db, plan } = ctx;
    const planId = plan.id;
    if (input.groups.length + input.categories.length === 0)
      throw invalid("import_empty", "Send at least one group or category.");
    unique([...input.groups.map((g) => g.id), ...input.categories.map((c) => c.id)]);

    const storedGroups = await db
      .select({ id: s.categoryGroups.id, system: s.categoryGroups.system })
      .from(s.categoryGroups)
      .where(eq(s.categoryGroups.planId, planId));
    const groupIds = new Set([...storedGroups.map((g) => g.id), ...input.groups.map((g) => g.id)]);
    const missing = input.categories.find((c) => !groupIds.has(c.groupId));
    if (missing)
      throw invalid(
        "import_unknown_group",
        `The category ${missing.name} is in a group that isn't in the plan. Send its group first.`,
      );

    const incomeGroups = new Set(
      [...storedGroups, ...input.groups].filter((g) => g.system === "income").map((g) => g.id),
    );
    if (incomeGroups.size > 1) throw invalid("import_income_twice", "A plan has one Income group.");
    const storedIncome = await db
      .select({ id: s.categories.id })
      .from(s.categories)
      .where(and(eq(s.categories.planId, planId), eq(s.categories.role, "income")));
    const income = new Set([
      ...storedIncome.map((c) => c.id),
      ...input.categories.filter((c) => c.role === "income").map((c) => c.id),
    ]);
    if (income.size > 1) throw invalid("import_income_twice", "A plan has one Income category.");

    const groups = input.groups.map((g): typeof s.categoryGroups.$inferInsert => ({ ...g, planId, ...stamp }));
    const categories = input.categories.map((c): typeof s.categories.$inferInsert => ({ ...c, planId, ...stamp }));
    return [...inserts(db, s.categoryGroups, groups), ...inserts(db, s.categories, categories)];
  });

export const importPayees = (ctx: ImportContext, step: ImportStep, input: z.infer<typeof importPayeesInput>) =>
  storeStep(ctx, step, async (stamp) => {
    const planId = ctx.plan.id;
    unique(input.payees.map((p) => p.id));
    const names = input.payees.map((p) => p.name);
    if (new Set(names).size !== names.length)
      throw invalid("import_payee_twice", "Two payees in the batch have the same name.");
    const rows = input.payees.map((p): typeof s.payees.$inferInsert => ({ ...p, planId, ...stamp }));
    return inserts(ctx.db, s.payees, rows);
  });

export const importTransactions = (
  ctx: ImportContext,
  step: ImportStep,
  input: z.infer<typeof importTransactionsInput>,
) =>
  storeStep(ctx, step, async (stamp) => {
    const { db, plan, user } = ctx;
    const planId = plan.id;
    unique([...input.transactions.map((t) => t.id), ...input.transactions.flatMap((t) => t.lines.map((l) => l.id))]);
    const refs = await references(db, planId, {
      accountIds: input.transactions.map((t) => t.accountId),
      payeeIds: input.transactions.flatMap((t) => (t.payeeId ? [t.payeeId] : [])),
      categoryIds: input.transactions.flatMap((t) => t.lines.flatMap((l) => (l.categoryId ? [l.categoryId] : []))),
    });

    const transactions: (typeof s.transactions.$inferInsert)[] = [];
    const lines: (typeof s.transactionLines.$inferInsert)[] = [];
    for (const t of input.transactions) {
      const where = `${t.date}, ${t.amount} cents`;
      refs.account(t.accountId, where);
      if (t.payeeId) refs.payee(t.payeeId, where);
      if (t.transferTransactionId === t.id)
        throw invalid("import_transfer_to_itself", `A transfer on ${where} points at itself.`);
      checkLines(t.amount, t.lines, where);
      for (const l of t.lines) {
        if (l.categoryId) refs.category(l.categoryId, where);
        if (l.month !== monthOf(t.date))
          throw invalid("import_line_month", `A line on ${where} has the month ${l.month}.`);
        lines.push({
          id: l.id,
          transactionId: t.id,
          planId,
          categoryId: l.categoryId,
          amount: l.amount,
          memo: l.memo,
          month: l.month,
          ...stamp,
        });
      }
      transactions.push({
        id: t.id,
        planId,
        accountId: t.accountId,
        date: t.date,
        amount: t.amount,
        payeeId: t.payeeId,
        payeeRaw: t.payeeRaw,
        memo: t.memo,
        status: "posted",
        cleared: t.cleared,
        needsReview: t.needsReview,
        transferTransactionId: t.transferTransactionId,
        source: "ynab",
        createdBy: user.id,
        ...stamp,
      });
    }
    return [...inserts(db, s.transactions, transactions), ...inserts(db, s.transactionLines, lines)];
  });

export const importScheduled = (ctx: ImportContext, step: ImportStep, input: z.infer<typeof importScheduledInput>) =>
  storeStep(ctx, step, async (stamp) => {
    const { db, plan, user } = ctx;
    const planId = plan.id;
    unique([...input.scheduled.map((t) => t.id), ...input.scheduled.flatMap((t) => t.lines.map((l) => l.id))]);
    const refs = await references(db, planId, {
      accountIds: input.scheduled.flatMap((t) => [t.accountId, ...(t.transferAccountId ? [t.transferAccountId] : [])]),
      payeeIds: input.scheduled.flatMap((t) => (t.payeeId ? [t.payeeId] : [])),
      categoryIds: input.scheduled.flatMap((t) => t.lines.flatMap((l) => (l.categoryId ? [l.categoryId] : []))),
    });

    const scheduled: (typeof s.scheduledTransactions.$inferInsert)[] = [];
    const lines: (typeof s.scheduledTransactionLines.$inferInsert)[] = [];
    for (const t of input.scheduled) {
      const where = `${t.nextDate}, ${t.amount} cents`;
      refs.account(t.accountId, where);
      if (t.transferAccountId) {
        refs.account(t.transferAccountId, where);
        if (t.transferAccountId === t.accountId)
          throw invalid("import_transfer_to_itself", `A scheduled transfer on ${where} is to its own account.`);
      }
      if (t.payeeId) refs.payee(t.payeeId, where);
      if (t.firstDate > t.nextDate)
        throw invalid("import_schedule_dates", `A scheduled transaction on ${where} starts after its next date.`);
      checkLines(t.amount, t.lines, where);
      for (const l of t.lines) {
        if (l.categoryId) refs.category(l.categoryId, where);
        lines.push({
          id: l.id,
          scheduledId: t.id,
          planId,
          categoryId: l.categoryId,
          amount: l.amount,
          memo: l.memo,
          ...stamp,
        });
      }
      scheduled.push({
        id: t.id,
        planId,
        accountId: t.accountId,
        transferAccountId: t.transferAccountId,
        frequency: t.frequency,
        firstDate: t.firstDate,
        nextDate: t.nextDate,
        amount: t.amount,
        payeeId: t.payeeId,
        memo: t.memo,
        ynabId: t.ynabId,
        createdBy: user.id,
        ...stamp,
      });
    }
    return [...inserts(db, s.scheduledTransactions, scheduled), ...inserts(db, s.scheduledTransactionLines, lines)];
  });

export const importAssignments = (
  ctx: ImportContext,
  step: ImportStep,
  input: z.infer<typeof importAssignmentsInput>,
) =>
  storeStep(ctx, step, async (stamp) => {
    const { db, plan } = ctx;
    const planId = plan.id;
    const notes = input.monthNotes ?? [];
    if (input.assignments.length + notes.length === 0)
      throw invalid("import_empty", "Send at least one assigned amount or month note.");
    unique(input.assignments.map((a) => `${a.month}|${a.categoryId}`));
    unique(notes.map((n) => n.month));
    const refs = await references(db, planId, { categoryIds: input.assignments.map((a) => a.categoryId) });
    for (const a of input.assignments) refs.category(a.categoryId, `${a.month}`);
    const rows = input.assignments.map((a): typeof s.assignments.$inferInsert => ({ ...a, planId, ...stamp }));
    const noteRows = notes.map((n): typeof s.monthNotes.$inferInsert => ({ ...n, planId, ...stamp }));
    return [...inserts(db, s.assignments, rows), ...inserts(db, s.monthNotes, noteRows)];
  });

/** The stored monthly totals, worked out in the browser with the same engine (`uploadRequests`). `finish` checks them. */
export const importTotals = (ctx: ImportContext, step: ImportStep, input: z.infer<typeof importTotalsInput>) =>
  storeStep(ctx, step, async () => {
    const { db, plan } = ctx;
    if (input.planMonths.length + input.categoryMonths.length === 0)
      throw invalid("import_empty", "Send at least one month's totals.");
    const refs = await references(db, plan.id, { categoryIds: input.categoryMonths.map((r) => r.categoryId) });
    for (const row of input.categoryMonths) refs.category(row.categoryId, row.month);
    return [
      ...inserts(
        db,
        s.planMonths,
        input.planMonths.map((r) => ({ ...r, planId: plan.id })),
      ),
      ...inserts(
        db,
        s.categoryMonths,
        input.categoryMonths.map((r) => ({ ...r, planId: plan.id })),
      ),
    ];
  });

// ——— Finish ———

/**
 * Checks everything arrived: the counts the browser expects, every transfer paired, and the monthly
 * totals adding up to the transactions and assigned amounts. Then records the import in the activity
 * list and opens the plan again.
 */
export async function finishImport(
  ctx: ImportContext,
  step: ImportStep,
  input: z.infer<typeof importFinishInput>,
): Promise<StepResult & { counts: ImportedCounts; activityId: string; summary: string }> {
  const { db, plan, user } = ctx;
  const planId = plan.id;
  const now = ctx.now ?? Date.now();
  const upload = await currentUpload(ctx, step.upload);
  if (upload.position !== step.position || step.position !== upload.total + 1) {
    throw conflict("import_out_of_order", `The import is at step ${upload.position}, not ${step.position}.`, {
      position: upload.position,
    });
  }

  const counts = await planCounts(db, planId);
  const short = (Object.keys(counts) as (keyof ImportedCounts)[]).filter((k) => counts[k] !== input.expected[k]);
  if (short.length > 0) {
    throw invalid(
      "import_incomplete",
      "Some of the import didn't arrive. Start it again.",
      Object.fromEntries(short.map((k) => [k, { expected: input.expected[k], stored: counts[k] }])),
    );
  }

  const other = db
    .$with("other")
    .as(
      db
        .select({ id: s.transactions.id, pair: s.transactions.transferTransactionId })
        .from(s.transactions)
        .where(eq(s.transactions.planId, planId)),
    );
  const [unpaired] = await db
    .with(other)
    .select({ n: count() })
    .from(s.transactions)
    .leftJoin(other, eq(other.id, s.transactions.transferTransactionId))
    .where(
      and(
        eq(s.transactions.planId, planId),
        isNotNull(s.transactions.transferTransactionId),
        sql`(${other.id} IS NULL OR ${other.pair} IS NOT ${s.transactions.id})`,
      ),
    );
  if ((unpaired?.n ?? 0) > 0) {
    throw invalid(
      "import_transfer_unpaired",
      `${unpaired?.n} transfers are missing their other side. Upload the import again.`,
    );
  }

  if ((await totalsThatDiffer(db, planId)) > 0) {
    throw invalid("import_totals", "The monthly totals don't add up to the transactions. Start the import again.");
  }

  const activityId = newId(now);
  const summary = `Imported ${counts.transactions.toLocaleString("en-CA")} transactions in ${counts.accounts} accounts from YNAB`;
  const kept = {
    ynabPlanName: upload.ynabPlanName,
    // When it began, not now: it can take days, and YNAB's data is from then.
    importedAt: upload.startedAt,
    importedBy: user.id,
    figures: input.figures,
    ynabPlanId: upload.ynabPlanId,
    lastUpdateAt: null,
    serverKnowledge: input.serverKnowledge ?? null,
    stamps: JSON.stringify([upload.startedAt]),
    acceptedAt: null,
    acceptedBy: null,
    cutOverDate: null,
  };
  const rowsWritten = await runBatch(db, [
    ...(await claimRevision(db, planId, now)),
    accountTotalsStatement(db, planId),
    db.insert(s.activityLog).values({
      id: activityId,
      householdId: plan.householdId,
      planId,
      actorUserId: user.id,
      at: now,
      action: "import.ynab",
      summary,
      undo: { changes: [] },
      undoable: false,
    }),
    db
      .insert(s.ynabImports)
      .values({ planId, ...kept })
      .onConflictDoUpdate({ target: s.ynabImports.planId, set: kept }),
    db.delete(s.ynabUploads).where(eq(s.ynabUploads.planId, planId)),
  ]);
  await countRows(db, rowsWritten, now);
  return { position: null, rowsWritten, counts, activityId, summary };
}

/**
 * Category months whose activity or assigned amount isn't the sum of the plan's own rows, and months
 * whose income isn't. D1 does the adding, so it costs the Worker nothing. Available and the money
 * carried between months are the engine's; the report compares them with YNAB's.
 */
async function totalsThatDiffer(db: Db, planId: string): Promise<number> {
  let found = 0;
  for (const query of totalsQueries(planId)) found += (await db.all<{ n: number }>(query))[0]?.n ?? 0;
  return found;
}

/** Two queries, each answering `n`, the months that differ: D1 allows 5 parts in a compound SELECT. */
export function totalsQueries(planId: string): SQL[] {
  const linesIn = (role: "spending" | "income") => sql`
    FROM transaction_lines l
    JOIN transactions t ON t.id = l.transaction_id
    JOIN accounts a ON a.id = t.account_id
    JOIN categories c ON c.id = l.category_id
    WHERE l.plan_id = ${planId} AND t.deleted_at IS NULL AND a.on_budget = 1 AND c.role = ${role}`;
  const categories = sql`
    SELECT count(*) AS n FROM (
      SELECT 1 FROM (
        SELECT 'activity' AS kind, l.month, l.category_id, l.amount ${linesIn("spending")}
        UNION ALL SELECT 'activity', month, category_id, -activity FROM category_months WHERE plan_id = ${planId}
        UNION ALL SELECT 'assigned', month, category_id, amount FROM assignments WHERE plan_id = ${planId}
        UNION ALL SELECT 'assigned', month, category_id, -assigned FROM category_months WHERE plan_id = ${planId}
      ) GROUP BY kind, month, category_id HAVING sum(amount) <> 0)`;
  const income = sql`
    SELECT count(*) AS n FROM (
      SELECT 1 FROM (
        SELECT l.month, l.amount ${linesIn("income")}
        UNION ALL SELECT month, -income FROM plan_months WHERE plan_id = ${planId}
      ) GROUP BY month HAVING sum(amount) <> 0)`;
  return [categories, income];
}

// ——— Helpers ———

/**
 * One insert for all the rows, which go to D1 as a single JSON value: far less work for the Worker than
 * a statement for every few rows, which D1's limit of 100 bound values would need. Every row has the
 * first one's columns; the table's other columns get their defaults. A row that's already there is left
 * as it is, or with `update` gets the sent values for those columns, if it's in the same plan.
 */
export function inserts<T extends SQLiteTable>(
  db: Db,
  table: T,
  rows: T["$inferInsert"][],
  update?: { target: SQLiteColumn[]; columns: string[] },
): BatchItem<"sqlite">[] {
  const first = rows[0];
  if (!first) return [];
  const columns = Object.entries(getTableColumns(table) as Record<string, SQLiteColumn>);
  const sent = columns.filter(([key]) => key in first);
  const json = JSON.stringify(
    (rows as Record<string, unknown>[]).map((row) =>
      sent.map(([key, column]) => {
        const value = row[key] ?? null;
        return value === null ? null : column.mapToDriverValue(value);
      }),
    ),
  );
  // Drizzle's insert from a select names every column of the table, in this order.
  const values = columns.map(([key, column]) => {
    if (key in first) return sql.raw(`value ->> ${sent.findIndex(([k]) => k === key)}`);
    if (column.default === undefined) return sql.raw("NULL");
    return is(column.default, SQL) ? column.default : sql`${column.mapToDriverValue(column.default)}`;
  });
  const insert = db.insert(table).select(sql`SELECT ${sql.join(values, sql`, `)} FROM json_each(${json}) WHERE true`);
  if (!update) return [insert.onConflictDoNothing()];
  const all = getTableColumns(table) as Record<string, SQLiteColumn>;
  const set = Object.fromEntries(update.columns.map((key) => [key, sql.raw(`excluded."${all[key]!.name}"`)]));
  return [
    insert.onConflictDoUpdate({
      target: update.target,
      set: set as never,
      setWhere: sql`${all.planId} = excluded.plan_id`,
    }),
  ];
}

/** Runs the statements as one batch and answers D1's rows written. */
export async function runBatch(db: Db, statements: BatchItem<"sqlite">[]): Promise<number> {
  let results: unknown[];
  try {
    results = await db.batch(statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
  } catch (err) {
    if (isConstraint(err, "FOREIGN KEY")) {
      throw invalid("import_missing_row", "A row points at something the plan doesn't have. Start the import again.");
    }
    if (isConstraint(err, "plan_revisions")) {
      throw conflict("plan_busy", "The plan was changed at the same moment. Try again.");
    }
    throw err;
  }
  return (results as { meta?: { rows_written?: number } }[]).reduce((n, r) => n + (r?.meta?.rows_written ?? 0), 0);
}

export function isConstraint(err: unknown, text: string): boolean {
  for (let e: unknown = err; e; e = (e as { cause?: unknown }).cause) {
    if (String((e as Error).message ?? e).includes(text)) return true;
  }
  return false;
}

/** Claims the plan's next revision, as `runWrite` does, so a write made at the same moment fails. */
async function claimRevision(db: Db, planId: string, now: number): Promise<BatchItem<"sqlite">[]> {
  const [current] = await db
    .select({ revision: sql<number | null>`max(${s.planRevisions.revision})` })
    .from(s.planRevisions)
    .where(eq(s.planRevisions.planId, planId));
  const revision = current?.revision ?? 0;
  return [
    db.insert(s.planRevisions).values({ planId, revision: revision + 1, createdAt: now }),
    db
      .delete(s.planRevisions)
      .where(and(eq(s.planRevisions.planId, planId), sql`${s.planRevisions.revision} <= ${revision}`)),
  ];
}

export function unique(ids: string[]) {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) throw invalid("import_duplicate", `The batch has ${id} twice.`);
    seen.add(id);
  }
}

export function checkLines(amount: number, lines: { amount: number }[], where: string) {
  const total = lines.reduce((sum, l) => sum + l.amount, 0);
  if (total !== amount)
    throw invalid("import_lines_total", `The lines of the transaction on ${where} add up to ${total} cents.`);
}

/** The plan's accounts, payees and categories among `ids`, to check each row points inside the plan. */
export async function references(
  db: Db,
  planId: string,
  ids: { accountIds?: string[]; payeeIds?: string[]; categoryIds?: string[] },
) {
  const found = async (table: typeof s.accounts | typeof s.payees | typeof s.categories, wanted: string[] = []) => {
    const set = new Set<string>();
    if (wanted.length === 0) return set;
    // One JSON value, so any number of IDs is one query.
    const rows = await db
      .select({ id: table.id })
      .from(table)
      .where(and(checked(table.planId, planId), among(table.id, [...new Set(wanted)])));
    for (const r of rows) set.add(r.id);
    return set;
  };
  const accounts = await found(s.accounts, ids.accountIds);
  const payees = await found(s.payees, ids.payeeIds);
  const categories = await found(s.categories, ids.categoryIds);
  const check = (set: Set<string>, what: string) => (id: string, where: string) => {
    if (!set.has(id))
      throw invalid("import_missing_row", `The ${what} of the row on ${where} isn't in the plan. Send it first.`);
  };
  return {
    account: check(accounts, "account"),
    payee: check(payees, "payee"),
    category: check(categories, "category"),
  };
}

/** How many of each kind of row the plan holds. */
async function planCounts(db: Db, planId: string): Promise<ImportedCounts> {
  const n = async (table: SQLiteTable & { planId: SQLiteColumn }) => {
    const [row] = await db.select({ n: count() }).from(table).where(eq(table.planId, planId));
    return row?.n ?? 0;
  };
  return {
    accounts: await n(s.accounts),
    groups: await n(s.categoryGroups),
    categories: await n(s.categories),
    payees: await n(s.payees),
    transactions: await n(s.transactions),
    lines: await n(s.transactionLines),
    scheduled: await n(s.scheduledTransactions),
    scheduledLines: await n(s.scheduledTransactionLines),
    assignments: await n(s.assignments),
    monthNotes: await n(s.monthNotes),
  };
}
