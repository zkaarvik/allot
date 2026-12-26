/**
 * Undo (technical design §12): put back the rows an activity changed, if nobody has changed them since.
 * The inverse goes through `runWrite`, so the totals are recalculated and the undo is itself logged.
 * Redo makes an undone change again from the same recipe, with the same check.
 */
import { and, eq, isNotNull, sql } from "drizzle-orm";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { together } from "../together";
import { type RowChange, rowKey, storedRows } from "./changes";
import { conflict, invalid, notFound, ServiceError } from "./errors";
import { unreconcileStatement } from "./reconcile";
import { undoSettlement } from "./settlements";
import { replayRead, resultFrom, runWrite, type UndoRecipe, type WriteContext, type WriteResult } from "./write";

export interface UndoContext {
  db: Db;
  user: s.User;
  scope?: WriteContext["scope"];
  now?: number;
  idempotencyKey?: string;
}

/** Refuses a change that isn't in the plan's own activity. */
async function requireInPlan(ctx: WriteContext, activityId: string) {
  const entry = await ctx.db.query.activityLog.findFirst({
    columns: { id: true },
    where: and(eq(s.activityLog.id, activityId), eq(s.activityLog.planId, ctx.planId)),
  });
  if (!entry) throw notFound("activity_not_found", "This change isn't in this plan's activity.");
}

/** What the request read about the plan, if that's the plan being changed: undoing can be asked for without one. */
const scopeOf = (ctx: UndoContext, planId: string) => (ctx.scope?.plan.id === planId ? ctx.scope : undefined);

/** The saved result of this request, if it was made before, and the household's activity entry. */
async function readEntry(ctx: UndoContext, activityId: string) {
  const { saved, entries } = await together(ctx.db, {
    saved: replayRead(ctx),
    entries: ctx.db
      .select()
      .from(s.activityLog)
      .where(and(eq(s.activityLog.id, activityId), eq(s.activityLog.householdId, ctx.user.householdId))),
  });
  return { earlier: resultFrom<null>(saved), entry: entries[0] };
}

/** Undoes a change in the plan's own activity. */
export async function undoInPlan(ctx: WriteContext, activityId: string): Promise<WriteResult<null>> {
  await requireInPlan(ctx, activityId);
  return undoActivity(ctx, activityId);
}

/** Makes an undone change in the plan's own activity again. */
export async function redoInPlan(ctx: WriteContext, activityId: string): Promise<WriteResult<null>> {
  await requireInPlan(ctx, activityId);
  return redoActivity(ctx, activityId);
}

/** Whether a stored row is as a recipe has it, by when it was last changed. Null when there's no row. */
const sameRow = (current: object | null, expected: object | null) =>
  current === null || expected === null
    ? current === expected
    : (current as { updatedAt?: number }).updatedAt === (expected as { updatedAt?: number }).updatedAt;

export async function undoActivity(ctx: UndoContext, activityId: string): Promise<WriteResult<null>> {
  // A retried undo returns its first result rather than "already undone".
  const { earlier, entry } = await readEntry(ctx, activityId);
  if (earlier) return earlier;
  if (!entry || !entry.planId) throw notFound("activity_not_found", "This change isn't in your household's activity.");
  if (!entry.undoable) throw invalid("not_undoable", `"${entry.summary}" can't be undone.`);
  if (entry.undoneBy) throw conflict("already_undone", `"${entry.summary}" has already been undone.`);

  const recipe = entry.undo as UndoRecipe;
  // A settlement changed both plans and may since be matched to the real e-Transfer: it has its own undo.
  if (entry.action === "settlement.settle") {
    const settlement = recipe.changes.find((c) => c.table === "settlements")?.after as { id: string } | undefined;
    if (settlement)
      return undoSettlement(
        {
          db: ctx.db,
          user: ctx.user,
          planId: entry.planId,
          scope: scopeOf(ctx, entry.planId),
          now: ctx.now,
          idempotencyKey: ctx.idempotencyKey,
        },
        settlement.id,
        { activityId: entry.id },
      );
  }
  return runWrite(
    {
      db: ctx.db,
      user: ctx.user,
      planId: entry.planId,
      scope: scopeOf(ctx, entry.planId),
      now: ctx.now,
      idempotencyKey: ctx.idempotencyKey,
    },
    async ({ db, now, activityId: undoId }) => {
      const inverse: RowChange[] = [];
      const stored = await storedRows(db, recipe.changes);
      // Reverse order, so rows are removed before the rows they depend on, and restored after them.
      for (const change of [...recipe.changes].reverse()) {
        const current = stored(change);
        if (!sameRow(current, change.after)) {
          throw conflict(
            "undo_conflict",
            `"${entry.summary}" can't be undone, because some of the same items were changed afterwards.`,
          );
        }
        // As it was, when it was last changed included: the change before this one can then be undone too.
        inverse.push({ table: change.table, before: current, after: change.before } as RowChange);
      }
      return {
        value: null,
        changes: inverse,
        action: "undo",
        summary: `Undid "${entry.summary}"`,
        undoable: false,
        registerUnknown: recipe.locked !== undefined,
        extra: [
          ...(recipe.locked ? [unreconcileStatement(db, recipe.locked, now)] : []),
          db.update(s.activityLog).set({ undoneBy: undoId }).where(eq(s.activityLog.id, entry.id)),
        ],
      };
    },
  );
}

/** Changes that take more than their recipe to make again, and what to do instead. */
const NOT_REDONE: Record<string, string> = {
  // Its undo may have split a real e-Transfer back out, in either plan.
  "settlement.settle": "Settle up again instead.",
  // Its recipe doesn't list the transactions, and undoing it gave them a new time.
  "account.reconcile": "Reconcile the account again instead.",
};

export async function redoActivity(ctx: UndoContext, activityId: string): Promise<WriteResult<null>> {
  // A retried redo returns its first result rather than "already been redone".
  const { earlier, entry } = await readEntry(ctx, activityId);
  if (earlier) return earlier;
  if (!entry || !entry.planId) throw notFound("activity_not_found", "This change isn't in your household's activity.");
  const instead = NOT_REDONE[entry.action];
  if (instead || !entry.undoable)
    throw invalid("not_redoable", [`"${entry.summary}" can't be redone.`, instead].filter(Boolean).join(" "));
  const undoneBy = entry.undoneBy;
  if (!undoneBy) throw conflict("not_undone", `"${entry.summary}" has already been redone.`);

  const { changes } = entry.undo as UndoRecipe;
  const refused = () =>
    conflict("redo_conflict", `"${entry.summary}" can't be redone, because some of the same items were changed since.`);
  try {
    return await runWrite(
      {
        db: ctx.db,
        user: ctx.user,
        planId: entry.planId,
        scope: scopeOf(ctx, entry.planId),
        now: ctx.now,
        idempotencyKey: ctx.idempotencyKey,
      },
      async ({ db, activityId: redoId }) => {
        const stored = await storedRows(db, changes);
        const seen = new Set<string>();
        for (const change of changes) {
          const key = `${change.table}|${rowKey(change.table, (change.before ?? change.after)!)}`;
          // A row's later changes in the same recipe start from its first one, not from what's stored.
          if (!seen.has(key) && !sameRow(stored(change), change.before)) throw refused();
          seen.add(key);
        }
        if (await usesDeletedCategory(db, changes)) throw refused();
        return {
          value: null,
          // When each row was last changed included, so the change can be undone again.
          changes,
          action: "redo",
          summary: `Redid "${entry.summary}"`,
          undoable: false,
          extra: [
            db.update(s.activityLog).set({ undoneBy: null }).where(eq(s.activityLog.id, entry.id)),
            // The redo undid the undo, which is how the activity list knows they cancel out.
            db.update(s.activityLog).set({ undoneBy: redoId }).where(eq(s.activityLog.id, undoneBy)),
          ],
        };
      },
    );
  } catch (err) {
    // Such as a payee someone has added since with the same name, or a row it points at that's gone.
    if (!(err instanceof ServiceError) && brokeConstraint(err)) throw refused();
    throw err;
  }
}

/**
 * Whether making these changes would put something in a category that has been deleted. With the change undone, the
 * category may have had nothing in it, so nothing had to be moved out first.
 */
async function usesDeletedCategory(db: Db, changes: readonly RowChange[]): Promise<boolean> {
  const categoryOf = (row: RowChange["after"]) => (row && "categoryId" in row ? row.categoryId : null);
  const ids = new Set(
    changes.map((c) => categoryOf(c.after)).filter((id, i) => id && id !== categoryOf(changes[i]!.before)),
  );
  if (ids.size === 0) return false;
  const gone = await db
    .select({ id: s.categories.id })
    .from(s.categories)
    .where(
      and(
        isNotNull(s.categories.deletedAt),
        sql`${s.categories.id} IN (SELECT value FROM json_each(${JSON.stringify([...ids])}))`,
      ),
    )
    .limit(1);
  return gone.length > 0;
}

function brokeConstraint(err: unknown): boolean {
  for (let e: unknown = err; e; e = (e as { cause?: unknown }).cause) {
    if (/(UNIQUE|FOREIGN KEY) constraint failed/i.test(String((e as Error).message ?? e))) return true;
  }
  return false;
}
