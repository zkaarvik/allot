/**
 * Every service write goes through `runWrite` (technical design §6.4, §12). One attempt:
 * 1. read the plan's revision, and what the totals need to know about the plan, in one trip to the database;
 * 2. let the service read what it needs and describe its change;
 * 3. write one atomic D1 batch: claim the next revision, apply the change, update the totals, log it.
 * If another writer claimed that revision first, the batch fails as a whole and the write is retried.
 */
import { and, eq, lt, lte, max, type SQL, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { ulid } from "ulid";
import { monthOf, todayIn } from "../../domain/months";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { type Found, type Reads, together } from "../together";
import type { PlanArea } from "../../domain/planAreas";
import { affectedAreas } from "./affectedAreas";
import { type RowChange, statementsFor } from "./changes";
import { conflict, notFound } from "./errors";
import { type RegisterTouch, registerTouch } from "./registerTouch";
import { type PlanFacts, planFactReads, totalsStatements } from "./totals";

export interface WriteContext {
  db: Db;
  user: s.User;
  planId: string;
  /** The plan and its household's time zone, when the request has read them already. */
  scope?: { plan: s.Plan; timeZone: string } | undefined;
  /** Unix milliseconds. Tests pass a fixed time. */
  now?: number;
  /** From the Idempotency-Key header: a repeat of a finished write returns its result again. */
  idempotencyKey?: string;
  /** Allot made this write by itself, such as entering a scheduled transaction: the activity names no one. */
  automatic?: boolean;
}

export interface Planned<T> {
  value: T;
  changes: RowChange[];
  /** A short machine name, such as "transaction.create". */
  action: string;
  /** One line for the activity list: "Added −$84.17 at Save-On-Foods in Scotiabank Visa". */
  summary: string;
  /** False for writes that can't be undone from the activity list. */
  undoable?: boolean;
  /** Statements outside the change set, applied after it (such as marking an entry undone). */
  extra?: BatchItem<"sqlite">[];
  /**
   * A second plan this write changes too (settling up changes both plans of a pair): its revision,
   * read while building, is claimed in the same batch, and its changes and totals are applied after
   * this plan's. Its activity entry is logged in that plan, not undoable on its own.
   */
  other?: OtherPlan;
  /**
   * Set by a reconciliation: its transactions are marked in one statement (`extra`), not row by row, so
   * the recipe says which ones instead of listing them. Undo recipes already saved use this name.
   */
  locked?: ReconciledTransactions;
  /** Set by ticking and unticking shared: the category each line has. */
  lineCategories?: LineCategories;
  /** `extra` changes transactions that `changes` doesn't list, so everything is read again, the registers in full. */
  registerUnknown?: boolean;
  /** Undoing or redoing: everything in the plan is read again, whatever `changes` lists. */
  affectsAll?: boolean;
}

/** The transactions one reconciliation marked: those in the account whose last change was at that moment. */
export interface ReconciledTransactions {
  accountId: string;
  at: number;
  /** The earliest date among them, so Undo needn't look before it. Recipes saved before this was added have none. */
  from?: string;
}

/**
 * The category each line had when it was ticked or unticked, by the line's id, so that sharing it again can tell
 * whether the category has changed since. Recipes saved before this was added have none.
 */
export type LineCategories = Record<string, string | null>;

export interface OtherPlan extends ReadOtherPlan {
  changes: RowChange[];
  /** The other plan's activity summary. */
  summary: string;
}

/** What a write needs to know about a second plan before changing it. */
interface ReadOtherPlan {
  plan: s.Plan;
  revision: number;
  /** What the totals need to know about it. */
  facts: PlanFacts;
}

/** Finds a second plan, for `otherPlanFrom`: `planId` can be a subquery. For a write's `reads`, so it's as of the same moment as the rest. */
export function otherPlanReads(db: Db, planId: SQL) {
  const facts = planFactReads(db, planId);
  return {
    otherPlan: db.select().from(s.plans).where(eq(s.plans.id, planId)),
    otherCurrent: revisionRead(db, planId),
    otherFirst: facts.first,
    otherLast: facts.last,
    otherAccounts: facts.accounts,
    otherCategories: facts.categories,
  };
}

/** The second plan `otherPlanReads` found. Refuses while a YNAB import is part way through, as `planRevision` does. */
export function otherPlanFrom(found: Found<ReturnType<typeof otherPlanReads>>): ReadOtherPlan {
  return {
    plan: found.otherPlan[0]!,
    revision: revisionFrom(found.otherCurrent),
    facts: {
      first: found.otherFirst,
      last: found.otherLast,
      accounts: found.otherAccounts,
      categories: found.otherCategories,
    },
  };
}

/**
 * A plan's latest revision, for a write that claims it. Refuses while a YNAB import
 * is part way through: it holds only some of the plan's data, and would find rows it didn't bring.
 */
export const planRevision = async (db: Db, planId: string) => revisionFrom(await revisionRead(db, planId));

const revisionRead = (db: Db, planId: string | SQL) =>
  db
    .select({
      revision: max(s.planRevisions.revision),
      importing: sql<number>`EXISTS (SELECT 1 FROM ${s.ynabUploads} WHERE ${s.ynabUploads.planId} = ${planId})`,
    })
    .from(s.planRevisions)
    .where(eq(s.planRevisions.planId, planId));

function revisionFrom([current]: Awaited<ReturnType<typeof revisionRead>>): number {
  if (current?.importing)
    throw conflict("import_unfinished", "The import from YNAB isn't finished, so the plan can't be changed yet.");
  return current?.revision ?? 0;
}

export interface WriteScope<R extends Reads = Record<never, never>> {
  db: Db;
  /** Amounts in its changes and summary are in `plan.currency`. */
  plan: s.Plan;
  user: s.User;
  now: number;
  /** Today's date in the household's time zone. */
  today: string;
  /** The id this write's activity entry will have. */
  activityId: string;
  /** What the reads given to `runWrite` found. */
  found: Found<R>;
}

export interface WriteResult<T> {
  value: T;
  activityId: string;
  /** The activity log's one-line summary, shown in the message after it. */
  summary: string;
  /** What it was logged as, which says whether it was a big change (`domain/activity.ts`). */
  action: string;
  undoable: boolean;
  /** What the write changed in the plan's registers; null when that's unknown or a lot. */
  register?: RegisterTouch | null;
  /** The parts of the plan it affects; null when that's unknown, so everything is read again. */
  affects?: PlanArea[] | null;
}

export interface UndoRecipe {
  changes: RowChange[];
  /** A second plan's changes (`Planned.other`). */
  other?: { planId: string; changes: RowChange[] };
  locked?: ReconciledTransactions;
  lineCategories?: LineCategories;
}

const ATTEMPTS = 3;
const KEY_LIFETIME = 24 * 60 * 60 * 1000;

/** The saved result of a write already made with this idempotency key, if any. */
export async function replay<T>(
  ctx: Pick<WriteContext, "db" | "user" | "idempotencyKey">,
): Promise<WriteResult<T> | null> {
  return resultFrom<T>((await replayRead(ctx)) ?? []);
}

/** Finds the saved result, for `resultFrom`. Null without a key. Not run yet, so it can be read together with other things. */
export const replayRead = (ctx: Pick<WriteContext, "db" | "user" | "idempotencyKey">) =>
  ctx.idempotencyKey
    ? ctx.db
        .select({ response: s.idempotencyKeys.response })
        .from(s.idempotencyKeys)
        .where(and(eq(s.idempotencyKeys.userId, ctx.user.id), eq(s.idempotencyKeys.key, ctx.idempotencyKey)))
    : null;

export const resultFrom = <T>([found]: { response: string }[]): WriteResult<T> | null =>
  found ? (JSON.parse(found.response) as WriteResult<T>) : null;

async function readScope({ db, user, planId }: WriteContext) {
  const [found] = await db
    .select({ plan: s.plans, timeZone: s.households.timeZone })
    .from(s.plans)
    .innerJoin(s.households, eq(s.households.id, s.plans.householdId))
    .where(and(eq(s.plans.id, planId), eq(s.plans.householdId, user.householdId)));
  if (!found) throw notFound("plan_not_found", "This plan doesn't exist in your household.");
  return found;
}

/**
 * `reads` are what the service knows it needs before it starts: they're read with the revision, and again on a retry.
 * They need names of their own: `saved`, `current` and those of `planFactReads` are taken.
 */
export async function runWrite<T, R extends Reads = Record<never, never>>(
  ctx: WriteContext,
  build: (scope: WriteScope<R>) => Promise<Planned<T>>,
  reads?: R,
): Promise<WriteResult<T>> {
  const { db, user, planId } = ctx;
  const { plan, timeZone } = ctx.scope ?? (await readScope(ctx));

  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const now = ctx.now ?? Date.now();
    const today = todayIn(timeZone, now);
    const activityId = ulid(now);
    // The revision is read along with the rest, so a change made after this makes the batch below fail.
    const own = { saved: replayRead(ctx), current: revisionRead(db, planId), ...planFactReads(db, planId) };
    const all = await together(db, { ...reads, ...own });
    const { saved, current, ...facts } = all as Found<typeof own>;
    const earlier = resultFrom<T>(saved);
    if (earlier) return earlier;
    const revision = revisionFrom(current);

    const planned = await build({ db, plan, user, now, today, activityId, found: all as Found<R> });
    // Each plan's totals are read by themselves, both at once.
    const [totals, others] = await Promise.all([
      totalsStatements(db, planId, planned.changes, monthOf(today), { facts }),
      planned.other
        ? otherPlanStatements(db, planned.other, user, now, monthOf(today), activityId, planned.action)
        : [],
    ]);
    const statements: BatchItem<"sqlite">[] = [
      db.insert(s.planRevisions).values({ planId, revision: revision + 1, createdAt: now }),
      db
        .delete(s.planRevisions)
        .where(and(eq(s.planRevisions.planId, planId), lte(s.planRevisions.revision, revision))),
      ...statementsFor(db, planned.changes),
      ...totals,
      db.insert(s.activityLog).values({
        id: activityId,
        householdId: plan.householdId,
        planId,
        actorUserId: ctx.automatic ? null : user.id,
        at: now,
        action: planned.action,
        summary: planned.summary,
        undo: {
          changes: planned.changes,
          ...(planned.other ? { other: { planId: planned.other.plan.id, changes: planned.other.changes } } : {}),
          ...(planned.locked ? { locked: planned.locked } : {}),
          ...(planned.lineCategories ? { lineCategories: planned.lineCategories } : {}),
        } satisfies UndoRecipe,
        undoable: planned.undoable ?? true,
      }),
      ...others,
      ...(planned.extra ?? []),
    ];
    const result: WriteResult<T> = {
      value: planned.value,
      activityId,
      summary: planned.summary,
      action: planned.action,
      undoable: planned.undoable ?? true,
      register: planned.registerUnknown ? null : registerTouch(planned.changes),
      affects: planned.registerUnknown || planned.affectsAll ? null : affectedAreas(planned.changes),
    };
    if (ctx.idempotencyKey) {
      statements.push(
        db
          .delete(s.idempotencyKeys)
          .where(and(eq(s.idempotencyKeys.userId, user.id), lt(s.idempotencyKeys.createdAt, now - KEY_LIFETIME))),
        db
          .insert(s.idempotencyKeys)
          .values({ userId: user.id, key: ctx.idempotencyKey, response: JSON.stringify(result), createdAt: now }),
      );
    }

    try {
      await db.batch(statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
      return result;
    } catch (err) {
      // The same request, sent twice at once: the other copy finished first, so return its result.
      const finished = isKeyConflict(err) ? await replay<T>(ctx) : null;
      if (finished) return finished;
      if (attempt < ATTEMPTS && isRevisionConflict(err)) continue;
      if (isRevisionConflict(err)) {
        throw conflict("plan_busy", `${plan.name} was changed by someone else at the same moment. Try again.`);
      }
      throw err;
    }
  }
  throw new Error("unreachable");
}

async function otherPlanStatements(
  db: Db,
  other: OtherPlan,
  user: s.User,
  now: number,
  month: ReturnType<typeof monthOf>,
  activityId: string,
  action: string,
): Promise<BatchItem<"sqlite">[]> {
  const planId = other.plan.id;
  return [
    db.insert(s.planRevisions).values({ planId, revision: other.revision + 1, createdAt: now }),
    db
      .delete(s.planRevisions)
      .where(and(eq(s.planRevisions.planId, planId), lte(s.planRevisions.revision, other.revision))),
    ...statementsFor(db, other.changes),
    ...(await totalsStatements(db, planId, other.changes, month, { facts: other.facts })),
    db.insert(s.activityLog).values({
      id: ulid(now),
      householdId: other.plan.householdId,
      planId,
      actorUserId: user.id,
      at: now,
      action,
      summary: other.summary,
      // Undone from the entry that made it: `activityId` in the acting plan.
      undo: { changes: [], linkedTo: activityId },
      undoable: false,
    }),
  ];
}

/** True when the batch failed because another writer claimed the same plan revision. */
export function isRevisionConflict(err: unknown): boolean {
  for (let e: unknown = err; e; e = (e as { cause?: unknown }).cause) {
    if (String((e as Error).message ?? e).includes("plan_revisions")) return true;
  }
  return false;
}

function isKeyConflict(err: unknown): boolean {
  for (let e: unknown = err; e; e = (e as { cause?: unknown }).cause) {
    if (String((e as Error).message ?? e).includes("idempotency_keys")) return true;
  }
  return false;
}

/** A fresh id for a new row. */
export function newId(now: number): string {
  return ulid(now);
}
