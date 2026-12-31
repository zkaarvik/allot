/**
 * Scheduled transactions (product plan §5.3): rent, salary and the like, upcoming until their date and
 * then entered as ordinary transactions. A schedule holds what each one will be, and the next date.
 *
 * Due ones are entered by the daily cron, and by the app when someone opens the plan before the cron has
 * run. Both go through `runWrite`, which moves the next date on in the same batch, so a date is never
 * entered twice. A bank transaction that arrives early is paired in the sync (`bankSync.ts`); one that
 * arrives later matches the entered transaction, as it would one typed by hand.
 */
import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { dayLabel } from "../../domain/dates";
import { type Cents, cents, formatMoney, negate } from "../../domain/money";
import { todayIn } from "../../domain/months";
import { nextScheduledDate, type ScheduleFrequency, scheduledDates } from "../../domain/schedule";
import { describeScheduleChange } from "../../domain/transactionChange";
import * as s from "../../db/schema";
import { chunks } from "../chunks";
import type { Db } from "../env";
import { type Found, together } from "../together";
import { created, deleted, type RowChange, updated } from "./changes";
import { invalid, notFound, ServiceError } from "./errors";
import { accountRead, payeeNamed, stamp } from "./lookups";
import {
  checkLines,
  lineCategoriesRead,
  type LineInput,
  lineRows,
  newTransaction,
  refuseClosed,
  requireDate,
  transferSides,
  usable,
} from "./transactions";
import { newId, runWrite, type WriteContext, type WriteScope } from "./write";

/** The most transactions entered in one write; anything left is entered by the next. */
const ENTER_LIMIT = 100;

type Scheduled = s.ScheduledTransaction & { lines: s.ScheduledTransactionLine[] };

/**
 * Schedules that can be entered: not deleted, in open accounts, and not in a plan whose YNAB import is
 * unfinished or still being checked, where a new transaction would show as a difference from YNAB.
 */
const enterable = (planId: string) =>
  and(
    eq(s.scheduledTransactions.planId, planId),
    isNull(s.scheduledTransactions.deletedAt),
    sql`not exists (select 1 from accounts a where a.id in (${s.scheduledTransactions.accountId}, ${s.scheduledTransactions.transferAccountId}) and a.closed = 1)`,
    sql`not exists (select 1 from ynab_imports y where y.plan_id = ${planId} and y.accepted_at is null)`,
    sql`not exists (select 1 from ynab_uploads y where y.plan_id = ${planId})`,
  );

/** The accounts a schedule uses: none once it's deleted. */
const accountsUsed = (row: s.ScheduledTransaction | null) =>
  row && row.deletedAt === null ? [row.accountId, row.transferAccountId] : [];

/** Refuses changes that would put a schedule in a closed account, where it would never be entered. */
export function refuseClosedSchedules(
  accounts: readonly Pick<s.Account, "id" | "name" | "closed">[],
  changes: readonly RowChange[],
) {
  const added = new Set<string | null>();
  for (const change of changes) {
    if (change.table !== "scheduled_transactions") continue;
    const before = accountsUsed(change.before);
    for (const id of accountsUsed(change.after)) if (!before.includes(id)) added.add(id);
  }
  refuseClosed(accounts.filter((a) => added.has(a.id)));
}

/** Some schedules' lines, in the order they were typed. */
const linesRead = (db: Db, scheduledIds: string[]) =>
  db
    .select()
    .from(s.scheduledTransactionLines)
    .where(inArray(s.scheduledTransactionLines.scheduledId, scheduledIds))
    // The order they were written in. Their IDs don't say: ones made in the same millisecond sort at random.
    .orderBy(sql`rowid`);

/** Each schedule with its lines. */
async function withLines(db: Db, schedules: s.ScheduledTransaction[]): Promise<Scheduled[]> {
  const lines = new Map<string, s.ScheduledTransactionLine[]>();
  for (const part of chunks(schedules.map((t) => t.id))) {
    for (const line of await linesRead(db, part)) {
      lines.set(line.scheduledId, [...(lines.get(line.scheduledId) ?? []), line]);
    }
  }
  return schedules.map((t) => ({ ...t, lines: lines.get(t.id) ?? [] }));
}

const dueSchedules = async (db: Db, planId: string, today: string) =>
  withLines(
    db,
    await db
      .select()
      .from(s.scheduledTransactions)
      .where(and(enterable(planId), lte(s.scheduledTransactions.nextDate, today)))
      .orderBy(asc(s.scheduledTransactions.nextDate), asc(s.scheduledTransactions.id)),
  );

/** Schedules for an account a bank feeds, for pairing with what arrives (`bankSync.ts`). */
export async function schedulesFor(db: Db, planId: string, accountIds: readonly string[]): Promise<Scheduled[]> {
  if (accountIds.length === 0) return [];
  const fed = new Set(accountIds);
  const rows = await db.select().from(s.scheduledTransactions).where(enterable(planId));
  return withLines(
    db,
    rows.filter((t) => fed.has(t.accountId) || (t.transferAccountId !== null && fed.has(t.transferAccountId))),
  );
}

/** Every schedule, the next one due first, and how many are due and waiting to be entered. */
export async function scheduledList(db: Db, planId: string, today: string) {
  const rows = await db
    .select({ scheduled: s.scheduledTransactions, payee: s.payees.name })
    .from(s.scheduledTransactions)
    .leftJoin(s.payees, eq(s.payees.id, s.scheduledTransactions.payeeId))
    .where(and(eq(s.scheduledTransactions.planId, planId), isNull(s.scheduledTransactions.deletedAt)))
    .orderBy(asc(s.scheduledTransactions.nextDate), asc(s.scheduledTransactions.id));
  const payees = new Map(rows.map((r) => [r.scheduled.id, r.payee]));
  const [due] = await db
    .select({ count: sql<number>`count(*)` })
    .from(s.scheduledTransactions)
    .where(and(enterable(planId), lte(s.scheduledTransactions.nextDate, today)));
  const schedules = await withLines(
    db,
    rows.map((r) => r.scheduled),
  );
  return {
    due: due?.count ?? 0,
    scheduled: schedules.map((t) => ({
      id: t.id,
      accountId: t.accountId,
      transferAccountId: t.transferAccountId,
      frequency: t.frequency,
      nextDate: t.nextDate,
      amount: t.amount,
      payee: payees.get(t.id) ?? null,
      memo: t.memo,
      lines: t.lines.map((l) => ({ id: l.id, categoryId: l.categoryId, amount: l.amount, memo: l.memo })),
    })),
  };
}

export interface ScheduleInput {
  accountId: string;
  /** For a transfer, the other account. The amount is `accountId`'s side: below zero when money leaves it. */
  transferAccountId?: string | null | undefined;
  frequency: ScheduleFrequency;
  /** The next date. */
  date: string;
  payee?: string | null | undefined;
  memo?: string | null | undefined;
  lines: LineInput[];
}

async function check(scope: WriteScope, input: ScheduleInput) {
  const { db, plan } = scope;
  requireDate(input.date);
  const found = await together(db, {
    account: accountRead(db, plan.id, input.accountId),
    chosen: lineCategoriesRead(db, plan.id, input.lines),
  });
  const account = usable(found.account);
  const amount = cents(input.lines.reduce((sum, l) => sum + l.amount, 0));
  if (!input.transferAccountId) {
    checkLines(account, input.lines, found.chosen);
    return { account, amount };
  }
  const [from, to] =
    amount < 0 ? [input.accountId, input.transferAccountId] : [input.transferAccountId, input.accountId];
  await transferSides(db, plan, {
    fromAccountId: from,
    toAccountId: to,
    amount: cents(Math.abs(amount)),
    date: input.date,
    // They're `accountId`'s side, and the categories belong to the budget's.
    lines: account.onBudget ? input.lines : input.lines.map((l) => ({ ...l, amount: negate(l.amount) })),
  });
  return { account, amount };
}

function refusePast(date: string, today: string) {
  if (date < today) throw invalid("schedule_in_past", "Choose today or a later date for the next one.");
}

const scheduleLines = (
  scope: WriteScope,
  scheduledId: string,
  lines: readonly LineInput[],
): s.ScheduledTransactionLine[] =>
  lines.map((l) => ({
    id: newId(scope.now),
    scheduledId,
    planId: scope.plan.id,
    categoryId: l.categoryId,
    amount: l.amount,
    memo: l.memo?.trim() || null,
    ...stamp(scope.now),
  }));

/** "−$1,800.00 at Hollyburn Properties in Chequing": what a schedule is, for the activity list. */
const named = (amount: Cents, payee: string | null | undefined, account: s.Account, currency: string) =>
  `${formatMoney(amount, currency)}${payee?.trim() ? ` at ${payee.trim()}` : ""} in ${account.name}`;

export function createScheduled(ctx: WriteContext, input: ScheduleInput) {
  return runWrite(ctx, async (scope) => {
    const { db, plan, now, today, user } = scope;
    const { account, amount } = await check(scope, input);
    refusePast(input.date, today);
    const payee = input.transferAccountId
      ? { payeeId: null, changes: [] }
      : await payeeNamed(db, plan.id, input.payee, now);
    const scheduled: s.ScheduledTransaction = {
      id: newId(now),
      planId: plan.id,
      accountId: account.id,
      transferAccountId: input.transferAccountId ?? null,
      frequency: input.frequency,
      firstDate: input.date,
      nextDate: input.date,
      amount,
      payeeId: payee.payeeId,
      memo: input.memo?.trim() || null,
      ynabId: null,
      deletedAt: null,
      createdBy: user.id,
      ...stamp(now),
    };
    return {
      value: { id: scheduled.id },
      changes: [
        ...payee.changes,
        created("scheduled_transactions", scheduled),
        ...scheduleLines(scope, scheduled.id, input.lines).map((l) => created("scheduled_transaction_lines", l)),
      ],
      action: "scheduled.create",
      summary: `Scheduled ${named(amount, input.payee, account, plan.currency)} for ${dayLabel(input.date, today)}`,
    };
  });
}

/** Finds a schedule of the plan with its lines, for `scheduledFrom`. Not run yet, so they're read in one trip. */
const scheduledReads = (db: Db, planId: string, id: string) => ({
  schedule: db
    .select()
    .from(s.scheduledTransactions)
    .where(
      and(
        eq(s.scheduledTransactions.id, id),
        eq(s.scheduledTransactions.planId, planId),
        isNull(s.scheduledTransactions.deletedAt),
      ),
    ),
  lines: linesRead(db, [id]),
});

function scheduledFrom({ schedule: [schedule], lines }: Found<ReturnType<typeof scheduledReads>>): Scheduled {
  if (!schedule) throw notFound("scheduled_not_found", "This scheduled transaction isn't in the plan any more.");
  return { ...schedule, lines };
}

const scheduledInPlan = async (db: Db, planId: string, id: string) =>
  scheduledFrom(await together(db, scheduledReads(db, planId, id)));

export function updateScheduled(ctx: WriteContext, id: string, input: ScheduleInput) {
  return runWrite(ctx, async (scope) => {
    const { db, plan, now, today } = scope;
    const { lines, ...before } = await scheduledInPlan(db, plan.id, id);
    const { account, amount } = await check(scope, input);
    const sameRhythm = input.date === before.nextDate && input.frequency === before.frequency;
    if (input.date !== before.nextDate) refusePast(input.date, today);
    const payee = input.transferAccountId
      ? { payeeId: null, changes: [] }
      : await payeeNamed(db, plan.id, input.payee, now);
    const after: s.ScheduledTransaction = {
      ...before,
      accountId: account.id,
      transferAccountId: input.transferAccountId ?? null,
      frequency: input.frequency,
      // A new date or rhythm starts from there; otherwise the 31st stays the 31st after a short month.
      firstDate: sameRhythm ? before.firstDate : input.date,
      nextDate: input.date,
      amount,
      payeeId: payee.payeeId,
      memo: input.memo?.trim() || null,
      updatedAt: now,
    };
    const newLines = scheduleLines(scope, id, input.lines);
    return {
      value: { id },
      changes: [
        ...payee.changes,
        updated("scheduled_transactions", before, after),
        // Last first, because Undo goes through the changes backwards and so writes them again in their order.
        ...lines.toReversed().map((l) => deleted("scheduled_transaction_lines", l)),
        ...newLines.map((l) => created("scheduled_transaction_lines", l)),
      ],
      action: "scheduled.update",
      summary: describeScheduleChange(
        { ...before, lines },
        { ...after, lines: newLines },
        named(amount, input.payee, account, plan.currency),
      ),
    };
  });
}

/** The schedule moved past the date it's at; a one-off, or one with no date left, is finished. */
export function advanced(schedule: Scheduled, now: number, through = schedule.nextDate): RowChange {
  const { lines: _lines, ...before } = schedule;
  const next = nextScheduledDate(before.frequency, before.firstDate, through);
  return updated(
    "scheduled_transactions",
    before,
    next ? { ...before, nextDate: next, updatedAt: now } : { ...before, deletedAt: now, updatedAt: now },
  );
}

/**
 * The transactions one date of a schedule becomes: one, or a transfer's two sides. A transfer's category
 * goes on its budget side, and only when the other side is a tracking account (§4.5).
 */
export function occurrence(
  plan: { id: string },
  schedule: Scheduled,
  date: string,
  now: number,
  context: { onBudget: ReadonlyMap<string, boolean>; categories: ReadonlySet<string> },
): { transaction: s.Transaction; lines: s.TransactionLine[] }[] {
  const scope = { now, plan, user: schedule.createdBy ? { id: schedule.createdBy } : null };
  const fields = { date, memo: schedule.memo, scheduledId: schedule.id };
  const lines: LineInput[] = schedule.lines.map((l) => ({
    categoryId: l.categoryId && context.categories.has(l.categoryId) ? l.categoryId : null,
    amount: cents(l.amount),
    memo: l.memo,
  }));
  const here = newTransaction(scope, {
    ...fields,
    accountId: schedule.accountId,
    amount: schedule.amount,
    payeeId: schedule.payeeId,
  });
  const hereOnBudget = context.onBudget.get(schedule.accountId) ?? true;
  if (!schedule.transferAccountId) {
    return [
      {
        transaction: here,
        lines: lineRows(scope, here, hereOnBudget ? lines : lines.map((l) => ({ ...l, categoryId: null }))),
      },
    ];
  }
  const there = newTransaction(scope, { ...fields, accountId: schedule.transferAccountId, amount: -schedule.amount });
  here.transferTransactionId = there.id;
  there.transferTransactionId = here.id;
  const thereOnBudget = context.onBudget.get(schedule.transferAccountId) ?? true;
  const plain = (amount: number): LineInput[] => [{ categoryId: null, amount: cents(amount) }];
  const crosses = hereOnBudget !== thereOnBudget;
  return [
    { transaction: here, lines: lineRows(scope, here, crosses && hereOnBudget ? lines : plain(schedule.amount)) },
    {
      transaction: there,
      lines: lineRows(
        scope,
        there,
        crosses && thereOnBudget ? lines.map((l) => ({ ...l, amount: negate(l.amount) })) : plain(-schedule.amount),
      ),
    },
  ];
}

const occurrenceReads = (db: Db, planId: string) => ({
  planAccounts: db.select().from(s.accounts).where(eq(s.accounts.planId, planId)),
  inUse: db
    .select({ id: s.categories.id })
    .from(s.categories)
    .where(and(eq(s.categories.planId, planId), isNull(s.categories.deletedAt))),
});

const occurrenceContextFrom = ({ planAccounts, inUse }: Found<ReturnType<typeof occurrenceReads>>) => ({
  onBudget: new Map(planAccounts.map((a) => [a.id, a.onBudget])),
  categories: new Set(inUse.map((c) => c.id)),
});

/** What `occurrence` needs to know about the plan: its accounts, and the categories still in use. */
export const occurrenceContext = async (db: Db, planId: string) =>
  occurrenceContextFrom(await together(db, occurrenceReads(db, planId)));

const rowsCreated = (made: ReturnType<typeof occurrence>): RowChange[] =>
  made.flatMap(({ transaction, lines }) => [
    created("transactions", transaction),
    ...lines.map((l) => created("transaction_lines", l)),
  ]);

async function nameOf(db: Db, schedule: s.ScheduledTransaction, currency: string) {
  const account = (await db.query.accounts.findFirst({ where: eq(s.accounts.id, schedule.accountId) }))!;
  const payee = schedule.payeeId
    ? (await db.query.payees.findFirst({ where: eq(s.payees.id, schedule.payeeId) }))?.name
    : null;
  return named(cents(schedule.amount), payee, account, currency);
}

/**
 * Enters everything due in the plan, each on its own date. Null when nothing is. It can't be undone as a
 * whole, since it would be entered again at once; delete the transaction instead.
 */
export async function enterDue(ctx: WriteContext) {
  const [plan] = await ctx.db
    .select({ timeZone: s.households.timeZone })
    .from(s.plans)
    .innerJoin(s.households, eq(s.households.id, s.plans.householdId))
    .where(eq(s.plans.id, ctx.planId));
  if (!plan) throw notFound("plan_not_found", "This plan doesn't exist in your household.");
  if ((await dueSchedules(ctx.db, ctx.planId, todayIn(plan.timeZone, ctx.now ?? Date.now()))).length === 0) return null;
  try {
    return await runWrite({ ...ctx, automatic: true }, async ({ db, plan, now, today }) => {
      const context = await occurrenceContext(db, plan.id);
      const changes: RowChange[] = [];
      let entered = 0;
      let first: Scheduled | null = null;
      for (const schedule of await dueSchedules(db, plan.id, today)) {
        const dates = scheduledDates(schedule, today, ENTER_LIMIT - entered);
        if (dates.length === 0) break;
        for (const date of dates) changes.push(...rowsCreated(occurrence(plan, schedule, date, now, context)));
        changes.push(advanced(schedule, now, dates.at(-1)));
        entered += dates.length;
        first ??= schedule;
      }
      // The other of the cron and the app got here first.
      if (!first) throw invalid("nothing_due", "Nothing scheduled is due.");
      return {
        value: { entered },
        changes,
        undoable: false,
        action: "scheduled.enter",
        summary:
          entered === 1
            ? `Entered the scheduled ${await nameOf(db, first, plan.currency)}`
            : `Entered ${entered} scheduled transactions`,
      };
    });
  } catch (error) {
    if (error instanceof ServiceError && error.code === "nothing_due") return null;
    throw error;
  }
}

/** Enters the next one today, ahead of its date. */
export function enterNow(ctx: WriteContext, id: string) {
  const { db, planId } = ctx;
  const reads = {
    ...scheduledReads(db, planId, id),
    ...occurrenceReads(db, planId),
    payee: db
      .select({ name: s.payees.name })
      .from(s.payees)
      .where(
        inArray(
          s.payees.id,
          db
            .select({ id: s.scheduledTransactions.payeeId })
            .from(s.scheduledTransactions)
            .where(eq(s.scheduledTransactions.id, id)),
        ),
      ),
  };
  const build = async ({ plan, now, today, found }: WriteScope<typeof reads>) => {
    const schedule = scheduledFrom(found);
    const inPlan = (accountId: string) => usable(found.planAccounts.filter((a) => a.id === accountId));
    const account = inPlan(schedule.accountId);
    if (schedule.transferAccountId) inPlan(schedule.transferAccountId);
    const name = named(cents(schedule.amount), found.payee[0]?.name, account, plan.currency);
    return {
      value: { id },
      changes: [
        ...rowsCreated(occurrence(plan, schedule, today, now, occurrenceContextFrom(found))),
        advanced(schedule, now),
      ],
      action: "scheduled.enter_now",
      summary: `Entered the scheduled ${name} today`,
    };
  };
  return runWrite(ctx, build, reads);
}

export function skipScheduled(ctx: WriteContext, id: string) {
  return runWrite(ctx, async ({ db, plan, now, today }) => {
    const schedule = await scheduledInPlan(db, plan.id, id);
    return {
      value: { id },
      changes: [advanced(schedule, now)],
      action: "scheduled.skip",
      summary: `Skipped the scheduled ${await nameOf(db, schedule, plan.currency)} on ${dayLabel(schedule.nextDate, today)}`,
    };
  });
}

export function deleteScheduled(ctx: WriteContext, id: string) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const { lines: _lines, ...before } = await scheduledInPlan(db, plan.id, id);
    return {
      value: { id },
      changes: [updated("scheduled_transactions", before, { ...before, deletedAt: now, updatedAt: now })],
      action: "scheduled.delete",
      summary: `Deleted the scheduled ${await nameOf(db, before, plan.currency)}`,
    };
  });
}

/** The daily cron's part: everything due, in every plan. One plan's failure doesn't stop the others. */
export async function enterDueEverywhere(env: Pick<Env, "DB">, now = Date.now()) {
  const db = drizzle(env.DB, { schema: s });
  // A day ahead of UTC, since a household's today can be; `enterDue` decides by its own time zone.
  const soon = new Date(now + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const plans = await db
    .selectDistinct({ planId: s.plans.id, householdId: s.plans.householdId })
    .from(s.scheduledTransactions)
    .innerJoin(s.plans, eq(s.plans.id, s.scheduledTransactions.planId))
    .where(and(isNull(s.scheduledTransactions.deletedAt), lte(s.scheduledTransactions.nextDate, soon)));
  const result = { entered: 0, failed: 0 };
  for (const { planId, householdId } of plans) {
    const user = await db.query.users.findFirst({ where: eq(s.users.householdId, householdId) });
    if (!user) continue;
    try {
      result.entered += (await enterDue({ db, user, planId, now }))?.value.entered ?? 0;
    } catch (error) {
      result.failed++;
      console.error("Entering scheduled transactions failed", error);
    }
  }
  console.log(JSON.stringify({ scheduled: result.entered, failed: result.failed }));
  return result;
}
