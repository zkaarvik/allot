/**
 * Undo (technical design §12): put back the rows an activity changed, if nobody has changed them since.
 * The inverse goes through `runWrite`, so the totals are recalculated and the undo is itself logged.
 */
import { and, eq } from "drizzle-orm";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { type RowChange, storedRows } from "./changes";
import { conflict, invalid, notFound } from "./errors";
import { unreconcileStatement } from "./reconcile";
import { undoSettlement } from "./settlements";
import { replay, runWrite, type UndoRecipe, type WriteContext, type WriteResult } from "./write";

export interface UndoContext {
  db: Db;
  user: s.User;
  now?: number;
  idempotencyKey?: string;
}

/** Undoes a change in the plan's own activity. */
export async function undoInPlan(ctx: WriteContext, activityId: string): Promise<WriteResult<null>> {
  const entry = await ctx.db.query.activityLog.findFirst({
    columns: { id: true },
    where: and(eq(s.activityLog.id, activityId), eq(s.activityLog.planId, ctx.planId)),
  });
  if (!entry) throw notFound("activity_not_found", "This change isn't in this plan's activity.");
  return undoActivity(ctx, entry.id);
}

export async function undoActivity(ctx: UndoContext, activityId: string): Promise<WriteResult<null>> {
  // A retried undo returns its first result rather than "already undone".
  const earlier = await replay<null>(ctx);
  if (earlier) return earlier;
  const entry = await ctx.db.query.activityLog.findFirst({
    where: and(eq(s.activityLog.id, activityId), eq(s.activityLog.householdId, ctx.user.householdId)),
  });
  if (!entry || !entry.planId) throw notFound("activity_not_found", "This change isn't in your household's activity.");
  if (!entry.undoable) throw invalid("not_undoable", `"${entry.summary}" can't be undone.`);
  if (entry.undoneBy) throw conflict("already_undone", `"${entry.summary}" has already been undone.`);

  const recipe = entry.undo as UndoRecipe;
  // A settlement changed both plans and may since be matched to the real e-Transfer: it has its own undo.
  if (entry.action === "settlement.settle") {
    const settlement = recipe.changes.find((c) => c.table === "settlements")?.after as { id: string } | undefined;
    if (settlement)
      return undoSettlement(
        { db: ctx.db, user: ctx.user, planId: entry.planId, now: ctx.now, idempotencyKey: ctx.idempotencyKey },
        settlement.id,
        { activityId: entry.id },
      );
  }
  return runWrite(
    { db: ctx.db, user: ctx.user, planId: entry.planId, now: ctx.now, idempotencyKey: ctx.idempotencyKey },
    async ({ db, now, activityId: undoId }) => {
      const inverse: RowChange[] = [];
      const stored = await storedRows(db, recipe.changes);
      // Reverse order, so rows are removed before the rows they depend on, and restored after them.
      for (const change of [...recipe.changes].reverse()) {
        const current = stored(change);
        const expected = change.after as { updatedAt?: number } | null;
        const unchanged =
          expected === null
            ? current === null
            : current !== null && (current as { updatedAt?: number }).updatedAt === expected.updatedAt;
        if (!unchanged) {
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
