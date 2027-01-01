/**
 * Undo (technical design §12): put back the rows an activity changed, if nobody has changed them since.
 * The inverse goes through `runWrite`, so the totals are recalculated and the undo is itself logged.
 * Redo makes an undone change again from the same recipe, with the same check.
 */
import { and, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import * as s from "../../db/schema";
import { among } from "../chunks";
import type { Db } from "../env";
import { together } from "../together";
import { closingReads, refuseClosing } from "./accounts";
import { deletingGroupReads, refuseDeletingGroup } from "./categories";
import { type RowChange, rowKey, storedRowReads, storedRowsIn } from "./changes";
import { conflict, invalid, notFound, ServiceError } from "./errors";
import { unreconcileStatement } from "./reconcile";
import { refuseClosedSchedules } from "./scheduled";
import {
  itemsFrom,
  itemsOnTransactionsRead,
  matchesFrom,
  matchesRead,
  refuseSharedMove,
  refuseTrackingShare,
  sharedItemNow,
} from "./sharedItems";
import { undoSettlement } from "./settlements";
import { namesLeft, refuseDeletedGroups, refuseTakenNames, takenNameReads } from "./takenNames";
import { refuseClosedBalances } from "./transactions";
import { replayRead, resultFrom, runWrite, type UndoRecipe, type WriteContext, type WriteResult } from "./write";

export interface UndoContext {
  db: Db;
  user: s.User;
  scope?: WriteContext["scope"];
  now?: number;
  idempotencyKey?: string;
}

/** What the request read about the plan, if that's the plan being changed: undoing can be asked for without one. */
const scopeOf = (ctx: UndoContext, planId: string) => (ctx.scope?.plan.id === planId ? ctx.scope : undefined);

/** The saved result of this request, if it was made before, or else the activity entry: the household's, or only `planId`'s. */
async function readEntry(ctx: UndoContext, activityId: string, planId?: string) {
  const { saved, entries } = await together(ctx.db, {
    saved: replayRead(ctx),
    entries: ctx.db
      .select()
      .from(s.activityLog)
      .where(and(eq(s.activityLog.id, activityId), eq(s.activityLog.householdId, ctx.user.householdId))),
  });
  const earlier = resultFrom<null>(saved);
  if (earlier) return { earlier };
  const entry = entries[0];
  if (planId && entry?.planId !== planId)
    throw notFound("activity_not_found", "This change isn't in this plan's activity.");
  if (!entry?.planId) throw notFound("activity_not_found", "This change isn't in your household's activity.");
  return { entry: { ...entry, planId: entry.planId } };
}

/** Undoes a change in the plan's own activity. */
export async function undoInPlan(ctx: WriteContext, activityId: string): Promise<WriteResult<null>> {
  return undoActivity(ctx, activityId, ctx.planId);
}

/** Makes an undone change in the plan's own activity again. */
export async function redoInPlan(ctx: WriteContext, activityId: string): Promise<WriteResult<null>> {
  return redoActivity(ctx, activityId, ctx.planId);
}

/** Finds the plan's accounts, for `refuseClosedBalances` and `refuseClosedSchedules`. */
const accountsRead = (db: Db, planId: string) => db.select().from(s.accounts).where(eq(s.accounts.planId, planId));

/**
 * Has a bank send everything again when undoing gives it back an account to feed and it has synced since `at`: what it
 * sent for the account meanwhile was passed over. What Allot already has is known by its IDs.
 */
function syncAgainStatements(db: Db, inverse: readonly RowChange[], at: number, now: number) {
  const fed = inverse.flatMap((c) =>
    c.table === "account_sources" && c.after?.activeTo === null ? [c.after.connectionAccountId] : [],
  );
  if (fed.length === 0) return [];
  const connectionIds = db
    .select({ id: s.connectionAccounts.connectionId })
    .from(s.connectionAccounts)
    .where(inArray(s.connectionAccounts.id, fed));
  return [
    db
      .update(s.connections)
      .set({ cursor: null, updatedAt: now })
      .where(and(inArray(s.connections.id, connectionIds), gte(s.connections.lastSyncedAt, at))),
  ];
}

/** The account that putting these rows from `from` to `to` closes, if any. A change closes one at most. */
function accountClosed(changes: readonly RowChange[], from: "before" | "after", to: "before" | "after") {
  for (const change of changes)
    if (change.table === "accounts" && change[from]?.closed === false && change[to]?.closed) return change[to];
  return undefined;
}

/** The group that redoing these changes deletes, if any: marked deleted, or removed. A change deletes one at most. */
function groupDeleted(changes: readonly RowChange[]) {
  for (const change of changes)
    if (change.table === "category_groups" && change.before?.deletedAt === null && change.after?.deletedAt !== null)
      return change.before;
  return undefined;
}

/** The transactions that putting these rows from `from` to `to` moves to another account. */
const movedTransactions = (changes: readonly RowChange[], from: "before" | "after", to: "before" | "after") =>
  changes.flatMap((c) => {
    if (c.table !== "transactions") return [];
    const [was, is] = [c[from], c[to]];
    return was && is && was.accountId !== is.accountId ? [{ id: is.id, from: was.accountId, to: is.accountId }] : [];
  });

type Moved = ReturnType<typeof movedTransactions>;

/** Finds the shared items on moved transactions, for `refuseSharedMoves`. Null when none is moved. */
const movedItemsRead = (db: Db, moved: Moved) =>
  moved.length === 0
    ? null
    : itemsOnTransactionsRead(
        db,
        among(
          s.transactionLines.transactionId,
          moved.map((m) => m.id),
        ),
      );

/**
 * Refuses to move a shared transaction to a tracking account. Sharing it doesn't change its own rows, so nothing else
 * here notices. An item the same change removes doesn't count. A change moves one transaction, or both sides of a
 * transfer, which is never shared, so the items are all on the one that moves.
 */
function refuseSharedMoves(
  moved: Moved,
  shared: Parameters<typeof itemsFrom>[0],
  accounts: readonly s.Account[],
  changes: readonly RowChange[],
) {
  const removed = new Set(
    changes.flatMap((c) => (c.table === "shared_items" && c.before && !c.after ? c.before.id : [])),
  );
  const items = itemsFrom(shared).filter((item) => !removed.has(item.id));
  if (items.length === 0) return;
  for (const move of moved)
    refuseSharedMove(
      items,
      move.from,
      accounts.find((a) => a.id === move.to)!,
    );
}

/**
 * Refuses to share a transaction again that's been moved to a tracking account since. The recipe has only the shared
 * item, so the check on `updated_at` misses the move. One the same change puts back goes back to its own account.
 */
function refuseSharedAgain(
  lines: readonly LineShared[],
  accounts: readonly s.Account[],
  changes: readonly RowChange[],
) {
  const putBack = putBackBy(changes);
  for (const line of lines)
    if (!putBack.has(line.transactionId)) refuseTrackingShare(accounts.find((a) => a.id === line.accountId)!);
}

/** What undoing these changes does, in reverse order: rows are removed before those they depend on, and restored after. */
const inverseOf = (changes: readonly RowChange[]) =>
  [...changes].reverse().map((c) => ({ table: c.table, before: c.after, after: c.before }) as RowChange);

/** Whether a stored row is as a recipe has it, by when it was last changed. Null when there's no row. */
const sameRow = (current: object | null, expected: object | null) =>
  current === null || expected === null
    ? current === expected
    : (current as { updatedAt?: number }).updatedAt === (expected as { updatedAt?: number }).updatedAt;

export async function undoActivity(ctx: UndoContext, activityId: string, inPlan?: string): Promise<WriteResult<null>> {
  // A retried undo returns its first result rather than "already undone".
  const { earlier, entry } = await readEntry(ctx, activityId, inPlan);
  if (earlier) return earlier;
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
  const refused = () =>
    conflict(
      "undo_conflict",
      `"${entry.summary}" can't be undone, because some of the same items were changed afterwards.`,
    );
  const closing = accountClosed(recipe.changes, "after", "before");
  const moved = movedTransactions(recipe.changes, "after", "before");
  const inverted = inverseOf(recipe.changes);
  const names = namesLeft(inverted);
  const undoing = runWrite(
    {
      db: ctx.db,
      user: ctx.user,
      planId: entry.planId,
      scope: scopeOf(ctx, entry.planId),
      now: ctx.now,
      idempotencyKey: ctx.idempotencyKey,
    },
    async ({ db, plan, now, activityId: undoId, found }) => {
      const restored: RowChange[] = [];
      const stored = storedRowsIn(recipe.changes, found);
      for (const change of inverted) {
        const current = stored(change);
        if (!sameRow(current, change.before)) {
          throw refused();
        }
        // As it was, when it was last changed included: the change before this one can then be undone too.
        restored.push({ ...change, before: current } as RowChange);
      }
      if (sharesChanged(found.linesShared, restored)) throw refused();
      const { changes: inverse, saved } = sharedAsNow(recipe, restored, found, now);
      refuseDeletedGroups(names, found);
      refuseTakenNames(names, found, "undo the change");
      refuseClosedBalances(found.planAccounts, inverse);
      refuseClosedSchedules(found.planAccounts, inverse);
      refuseSharedMoves(moved, found.movedItems, found.planAccounts, inverse);
      refuseSharedAgain(found.linesShared, found.planAccounts, inverse);
      if (closing) refuseClosing(closing, plan.currency, found);
      return {
        value: null,
        changes: inverse,
        action: "undo",
        summary: `Undid "${entry.summary}"`,
        undoable: false,
        affectsAll: true,
        registerUnknown: recipe.locked !== undefined,
        extra: [
          ...(recipe.locked ? [unreconcileStatement(db, recipe.locked, now)] : []),
          ...syncAgainStatements(db, inverse, entry.at, now),
          db
            .update(s.activityLog)
            .set({ undoneBy: undoId, ...saved })
            .where(eq(s.activityLog.id, entry.id)),
        ],
      };
    },
    {
      ...storedRowReads(ctx.db, recipe.changes),
      ...sharedReads(ctx.db, entry.planId, inverted),
      planAccounts: accountsRead(ctx.db, entry.planId),
      movedItems: movedItemsRead(ctx.db, moved),
      ...takenNameReads(ctx.db, entry.planId, names),
      ...closingReads(ctx.db, entry.planId, closing?.id),
    },
  );
  return undoing.catch((err: unknown) => {
    // Such as a payee it added that a bank's transaction has been given since.
    if (!(err instanceof ServiceError) && brokeConstraint(err)) throw refused();
    throw err;
  });
}

/** Changes that take more than their recipe to make again, and what to do instead. */
const NOT_REDONE: Record<string, string> = {
  // Its undo may have split a real e-Transfer back out, in either plan.
  "settlement.settle": "Settle up again instead.",
  // Its recipe doesn't list the transactions, and undoing it gave them a new time.
  "account.reconcile": "Reconcile the account again instead.",
};

export async function redoActivity(ctx: UndoContext, activityId: string, inPlan?: string): Promise<WriteResult<null>> {
  // A retried redo returns its first result rather than "already been redone".
  const { earlier, entry } = await readEntry(ctx, activityId, inPlan);
  if (earlier) return earlier;
  const instead = NOT_REDONE[entry.action];
  if (instead || !entry.undoable)
    throw invalid("not_redoable", [`"${entry.summary}" can't be redone.`, instead].filter(Boolean).join(" "));
  const undoneBy = entry.undoneBy;
  if (!undoneBy) throw conflict("not_undone", `"${entry.summary}" has already been redone.`);

  const recipe = entry.undo as UndoRecipe;
  const { changes } = recipe;
  const closing = accountClosed(changes, "before", "after");
  const deleting = groupDeleted(changes);
  const moved = movedTransactions(changes, "before", "after");
  const names = namesLeft(changes);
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
      async ({ db, plan, now, activityId: redoId, found }) => {
        const stored = storedRowsIn(changes, found);
        const seen = new Set<string>();
        for (const change of changes) {
          const key = `${change.table}|${rowKey(change.table, (change.before ?? change.after)!)}`;
          // A row's later changes in the same recipe start from its first one, not from what's stored.
          if (!seen.has(key) && !sameRow(stored(change), change.before)) throw refused();
          seen.add(key);
        }
        if (found.deletedCategory.length > 0 || sharesChanged(found.linesShared, changes)) throw refused();
        const { changes: redone, saved } = sharedAsNow(recipe, changes, found, now);
        // Adding a category to the group, or moving one there, doesn't change the group's own row.
        if (deleting) refuseDeletingGroup(deleting, found);
        refuseDeletedGroups(names, found);
        refuseTakenNames(names, found, "redo the change");
        refuseClosedBalances(found.planAccounts, changes);
        refuseClosedSchedules(found.planAccounts, changes);
        refuseSharedMoves(moved, found.movedItems, found.planAccounts, changes);
        refuseSharedAgain(found.linesShared, found.planAccounts, changes);
        if (closing) refuseClosing(closing, plan.currency, found);
        return {
          value: null,
          // When each row was last changed included, so the change can be undone again.
          changes: redone,
          action: "redo",
          summary: `Redid "${entry.summary}"`,
          undoable: false,
          affectsAll: true,
          extra: [
            db
              .update(s.activityLog)
              .set({ undoneBy: null, ...saved })
              .where(eq(s.activityLog.id, entry.id)),
            // The redo undid the undo, which is how the activity list knows they cancel out.
            db.update(s.activityLog).set({ undoneBy: redoId }).where(eq(s.activityLog.id, undoneBy)),
          ],
        };
      },
      {
        ...storedRowReads(ctx.db, changes),
        deletedCategory: deletedCategoryRead(ctx.db, changes),
        ...sharedReads(ctx.db, entry.planId, changes),
        ...deletingGroupReads(ctx.db, deleting?.id),
        planAccounts: accountsRead(ctx.db, entry.planId),
        movedItems: movedItemsRead(ctx.db, moved),
        ...takenNameReads(ctx.db, entry.planId, names),
        ...closingReads(ctx.db, entry.planId, closing?.id),
      },
    );
  } catch (err) {
    // Such as a payee someone has added since with the same name, or a row it points at that's gone.
    if (!(err instanceof ServiceError) && brokeConstraint(err)) throw refused();
    throw err;
  }
}

/**
 * Finds a deleted category that making these changes would put something in. With the change undone, the category may
 * have had nothing in it, so nothing had to be moved out first. Null when they put nothing in one.
 */
function deletedCategoryRead(db: Db, changes: readonly RowChange[]) {
  const categoryOf = (row: RowChange["after"]) => (row && "categoryId" in row ? row.categoryId : null);
  const ids = new Set(
    changes.map((c) => categoryOf(c.after)).filter((id, i) => id && id !== categoryOf(changes[i]!.before)),
  );
  if (ids.size === 0) return null;
  return db
    .select({ id: s.categories.id })
    .from(s.categories)
    .where(
      and(
        isNotNull(s.categories.deletedAt),
        sql`${s.categories.id} IN (SELECT value FROM json_each(${JSON.stringify([...ids])}))`,
      ),
    )
    .limit(1);
}

/** The shared items these changes add. */
const itemsAdded = (changes: readonly RowChange[]) =>
  changes.flatMap((c) => (c.table === "shared_items" && !c.before && c.after ? [c.after] : []));

/** Finds the lines these changes share, each with its transaction, and the plan's category matches. Nothing when they share none. */
function sharedReads(db: Db, planId: string, changes: readonly RowChange[]) {
  const lineIds = itemsAdded(changes).map((item) => item.lineId);
  return lineIds.length === 0
    ? { linesShared: null, matches: null }
    : { linesShared: linesSharedRead(db, lineIds), matches: matchesRead(db, planId) };
}

const linesSharedRead = (db: Db, lineIds: readonly string[]) =>
  db
    .select({
      id: s.transactionLines.id,
      amount: s.transactionLines.amount,
      transactionId: s.transactionLines.transactionId,
      deletedAt: s.transactions.deletedAt,
      transferTransactionId: s.transactions.transferTransactionId,
      accountId: s.transactions.accountId,
      categoryId: s.transactionLines.categoryId,
      date: s.transactions.date,
      payee: s.payees.name,
      memo: s.transactions.memo,
    })
    .from(s.transactionLines)
    .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
    .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
    .where(among(s.transactionLines.id, lineIds));

type LineShared = Awaited<ReturnType<typeof linesSharedRead>>[number];

/** The transactions and lines these changes put back or change. */
const putBackBy = (changes: readonly RowChange[]) =>
  new Set(
    changes.flatMap((c) =>
      (c.table === "transactions" || c.table === "transaction_lines") && c.after ? [c.after.id] : [],
    ),
  );

/**
 * These changes, with the items they share brought up to date with their transactions (`sharedItemNow`), for the same
 * reason as `sharesChanged`. An item that differs gets a new time, so an earlier change to it can't be undone over it.
 * `saved` puts it in the entry's own recipe too, so this undo can still be redone, or the redo undone.
 */
function sharedAsNow(
  recipe: UndoRecipe,
  changes: RowChange[],
  found: { linesShared: readonly LineShared[]; matches: Awaited<ReturnType<typeof matchesRead>> },
  now: number,
): { changes: RowChange[]; saved?: { undo: UndoRecipe } } {
  const putBack = putBackBy(changes);
  const matches = matchesFrom(found.matches);
  const lines = new Map(found.linesShared.map((l) => [l.id, l]));
  const lineCategories = { ...recipe.lineCategories };
  const differing = new Map<string, s.SharedItem>();
  for (const item of itemsAdded(changes)) {
    const line = lines.get(item.lineId);
    if (!line || putBack.has(line.transactionId)) continue;
    const then = putBack.has(line.id) ? undefined : recipe.lineCategories?.[line.id];
    const transaction = { date: line.date, description: line.payee ?? line.memo ?? "" };
    const current = sharedItemNow(item, transaction, line, then, matches, now);
    if (current === item) continue;
    differing.set(item.id, current);
    if (then !== undefined) lineCategories[line.id] = line.categoryId;
  }
  if (differing.size === 0) return { changes };
  const upToDate = (c: RowChange): RowChange => {
    if (c.table !== "shared_items") return c;
    if (!c.before && c.after) return { ...c, after: differing.get(c.after.id) ?? c.after };
    if (c.before && !c.after) return { ...c, before: differing.get(c.before.id) ?? c.before };
    return c;
  };
  return {
    changes: changes.map(upToDate),
    saved: { undo: { ...recipe, changes: recipe.changes.map(upToDate), lineCategories } },
  };
}

/**
 * Whether these changes would share a line whose amount isn't what the shared item has, or whose transaction has been
 * deleted or made a transfer. Ticking shared changes only the item, so the check on `updated_at` misses what has
 * happened to its transaction since. One that the same changes put back is as they have it. A shared cost is its
 * line's amount with the sign changed.
 */
function sharesChanged(lines: readonly LineShared[], changes: readonly RowChange[]) {
  const putBack = putBackBy(changes);
  const items = new Map(itemsAdded(changes).map((item) => [item.lineId, item]));
  return lines.some(
    (line) =>
      !putBack.has(line.transactionId) &&
      (line.deletedAt !== null ||
        line.transferTransactionId !== null ||
        (!putBack.has(line.id) && line.amount !== -items.get(line.id)!.originalAmount)),
  );
}

function brokeConstraint(err: unknown): boolean {
  for (let e: unknown = err; e; e = (e as { cause?: unknown }).cause) {
    if (/(UNIQUE|FOREIGN KEY) constraint failed/i.test(String((e as Error).message ?? e))) return true;
  }
  return false;
}
