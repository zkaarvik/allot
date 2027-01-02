/**
 * Ticking lines as shared (product plan §6.1–6.2, technical design §11). A shared item belongs to the
 * sharing pair and points at the payer plan's line. Its state is derived from its tab: none is To
 * share, an open tab On a tab, a closed tab Settled. Writes here go through the payer plan's
 * `runWrite`, so they're undoable like any other change to it.
 *
 * Changing or removing a shared line also goes through `sharedLineChanges`, so an item never points at
 * a line that's gone, and a settled item's amount never changes behind its settlement.
 */
import { and, eq, inArray, isNotNull, ne, or, type SQL, sql } from "drizzle-orm";
import { cents, formatMoney } from "../../domain/money";
import { FULL_BPS, usualShareOf, validateShareBps } from "../../domain/settlement";
import * as s from "../../db/schema";
import { among, checked, chunks } from "../chunks";
import type { Db } from "../env";
import { type Found, together } from "../together";
import { created, deleted, type RowChange, updated } from "./changes";
import { conflict, invalid, notFound } from "./errors";
import { stamp } from "./lookups";
import { type LineCategories, newId, runWrite, type WriteContext } from "./write";

export type SharedState = "to_share" | "on_tab" | "settled";

export function stateOf(tabStatus: "open" | "closed" | null): SharedState {
  return tabStatus === null ? "to_share" : tabStatus === "open" ? "on_tab" : "settled";
}

/** Finds the pairs a plan shares in, for `requiredPair`. Not run yet, so it can be read together with other things. */
export const pairsRead = (db: Db, planId: string) =>
  db
    .select()
    .from(s.sharingPairs)
    .where(or(eq(s.sharingPairs.planAId, planId), eq(s.sharingPairs.planBId, planId)));

/** The pair a plan shares in. A plan in several pairs (not in v1) must name one. */
export async function pairOfPlan(db: Db, planId: string, pairId?: string | null): Promise<s.SharingPair | null> {
  return pairFrom(await pairsRead(db, planId), pairId);
}

function pairFrom(pairs: s.SharingPair[], pairId?: string | null): s.SharingPair | null {
  if (pairId) return pairs.find((p) => p.id === pairId) ?? null;
  if (pairs.length > 1)
    throw invalid(
      "pair_required",
      "This plan shares expenses with more than one plan. Choose which one this is shared with.",
    );
  return pairs[0] ?? null;
}

/** The pair a plan shares in, refused when it doesn't share with any. */
export async function requirePair(db: Db, plan: Pick<s.Plan, "id" | "name">): Promise<s.SharingPair> {
  return requiredPair(await pairsRead(db, plan.id), plan);
}

/** The pair `pairsRead` found, refused when there's none. */
export function requiredPair(pairs: s.SharingPair[], plan: Pick<s.Plan, "name">): s.SharingPair {
  const pair = pairFrom(pairs);
  if (!pair)
    throw invalid("not_sharing", `${plan.name} doesn't share expenses with another plan yet. Set it up in Settings.`);
  return pair;
}

type ItemWithState = s.SharedItem & { state: SharedState };

const itemsRead = (db: Db, where: SQL) =>
  db
    .select({ item: s.sharedItems, tabStatus: s.tabs.status })
    .from(s.sharedItems)
    .leftJoin(s.tabs, eq(s.tabs.id, s.sharedItems.tabId))
    .where(where);

/**
 * Finds the shared items on some transactions' lines, for `itemsFrom`. `which` picks the lines. Not run yet, so it
 * can be read together with other things.
 */
export const itemsOnTransactionsRead = (db: Db, which: SQL) =>
  itemsRead(
    db,
    inArray(s.sharedItems.lineId, db.select({ id: s.transactionLines.id }).from(s.transactionLines).where(which)),
  );

/** The shared items found, with their state. */
export const itemsFrom = (rows: Awaited<ReturnType<typeof itemsRead>>): ItemWithState[] =>
  rows.map((r) => ({ ...r.item, state: stateOf(r.tabStatus) }));

/** The shared items on these lines, with their state. */
export async function itemsOnLines(db: Db, lineIds: readonly string[]) {
  return lineIds.length === 0 ? [] : itemsFrom(await itemsRead(db, among(s.sharedItems.lineId, lineIds)));
}

/** A line's amount as a shared cost: outflows are positive, refunds negative. */
const costOf = (lineAmount: number) => -lineAmount;

function checkPart(original: number, shared: number) {
  if (shared === 0 || Math.sign(shared) !== Math.sign(original) || Math.abs(shared) > Math.abs(original)) {
    throw invalid("shared_amount_invalid", "The shared part has to be above zero and no more than the whole amount.");
  }
}

export function refuseLocked(item: { state: SharedState }, what: string) {
  if (item.state === "settled")
    throw conflict("shared_settled", `${what} is shared and already settled. Undo the settlement first.`);
  if (item.state === "on_tab")
    throw conflict(
      "shared_on_tab",
      `${what} is shared and on a tab. Take it off the tab on the Settle up screen first.`,
    );
}

/**
 * Refuses to move a shared transaction to a tracking account, where nothing can be shared: the other person would
 * still owe their part. One that's already in a tracking account can be changed while it stays there.
 */
export function refuseSharedMove(items: readonly ItemWithState[], fromAccountId: string, to: s.Account) {
  if (items.length === 0 || to.onBudget || to.id === fromAccountId) return;
  for (const item of items) refuseLocked(item, "This transaction");
  throw invalid(
    "tracking_account",
    `${to.name} is a tracking account, so its transactions can't be shared. Untick shared first.`,
  );
}

/** Refuses to share what's in a tracking account. */
export function refuseTrackingShare(account: Pick<s.Account, "name" | "onBudget">) {
  if (!account.onBudget)
    throw invalid("tracking_account", `${account.name} is a tracking account, so its transactions can't be shared.`);
}

/** The shared category each of a plan's categories is matched to in Settings. */
export type CategoryMatches = ReadonlyMap<string, string>;

/** Finds a plan's category matches, for `matchesFrom`. Not run yet, so it can be read together with other things. */
export const matchesRead = (db: Db, planId: string) =>
  db
    .select({
      categoryId: s.sharedCategoryMappings.categoryId,
      sharedCategoryId: s.sharedCategoryMappings.sharedCategoryId,
    })
    .from(s.sharedCategoryMappings)
    .where(and(eq(s.sharedCategoryMappings.planId, planId), eq(s.sharedCategoryMappings.kind, "import")));

export const matchesFrom = (rows: Awaited<ReturnType<typeof matchesRead>>): CategoryMatches =>
  new Map(rows.map((m) => [m.categoryId, m.sharedCategoryId]));

const matchOf = (matches: CategoryMatches, categoryId: string | null) =>
  categoryId === null ? null : (matches.get(categoryId) ?? null);

type LineChange = { before: s.TransactionLine; after: s.TransactionLine };
type Categorised = Pick<s.TransactionLine, "categoryId">;

/**
 * The shared category of an item whose line changed: the new category's match, when the item has none yet or still
 * has the old category's. One chosen by hand stays, as does a settled item's, and an item on a tab always keeps one.
 */
export function sharedCategoryAfter(
  item: ItemWithState,
  { before, after }: { before: Categorised; after: Categorised },
  matches: CategoryMatches,
) {
  const current = item.sharedCategoryId;
  if (item.state === "settled" || before.categoryId === after.categoryId) return current;
  if (current !== null && current !== matchOf(matches, before.categoryId)) return current;
  const match = matchOf(matches, after.categoryId);
  return match === null && item.state === "on_tab" ? current : match;
}

/** The shared-item changes that go with giving lines another category, and changing nothing else about them. */
export function sharedCategoryChanges(
  items: readonly ItemWithState[],
  lines: readonly LineChange[],
  matches: CategoryMatches,
  now: number,
): RowChange[] {
  const byId = new Map(lines.map((l) => [l.before.id, l]));
  return items.flatMap((item) => {
    const line = byId.get(item.lineId);
    const sharedCategoryId = line ? sharedCategoryAfter(item, line, matches) : item.sharedCategoryId;
    if (sharedCategoryId === item.sharedCategoryId) return [];
    const { state: _state, ...row } = item;
    return [updated("shared_items", row, { ...row, sharedCategoryId, updatedAt: now })];
  });
}

/**
 * The shared-item changes that go with changing a transaction's lines: `items` are those on its lines, `kept`
 * lines keep their id (with their new amount and category), and `removed` lines go away.
 * An item that isn't settled follows its line. A settled one stays as it was settled, and its line can't be given
 * another amount. Only a To share item can lose its line.
 */
export function sharedLineChanges(
  items: readonly ItemWithState[],
  transaction: { date: string; description: string },
  kept: readonly LineChange[],
  removed: readonly s.TransactionLine[],
  matches: CategoryMatches,
  now: number,
): RowChange[] {
  const changes: RowChange[] = [];
  for (const item of items) {
    const { state, ...row } = item;
    const gone = removed.find((l) => l.id === item.lineId);
    if (gone) {
      refuseLocked(item, "A line you removed");
      changes.push(deleted("shared_items", row));
      continue;
    }
    const change = kept.find((k) => k.before.id === item.lineId)!;
    const original = costOf(change.after.amount);
    if (state === "settled") {
      // A bank can have changed the line's amount since it was settled, so leaving it as it is now is allowed too.
      if (original !== item.originalAmount && change.before.amount !== change.after.amount)
        throw conflict(
          "shared_settled",
          "This line is shared and already settled, so its amount can't change. Undo the settlement first.",
        );
      continue;
    }
    let sharedAmount = item.sharedAmount;
    if (original !== item.originalAmount) {
      const whole = item.sharedAmount === item.originalAmount;
      const fits =
        original !== 0 &&
        Math.sign(item.sharedAmount) === Math.sign(original) &&
        Math.abs(item.sharedAmount) <= Math.abs(original);
      if (original === 0) throw invalid("shared_amount_zero", "A shared line can't be zero. Untick shared first.");
      sharedAmount = whole || !fits ? original : item.sharedAmount;
    }
    const after = {
      ...row,
      originalAmount: original,
      sharedAmount,
      sharedCategoryId: sharedCategoryAfter(item, change, matches),
      date: transaction.date,
      description: transaction.description,
    };
    if (
      after.originalAmount !== row.originalAmount ||
      after.sharedAmount !== row.sharedAmount ||
      after.sharedCategoryId !== row.sharedCategoryId ||
      after.date !== row.date ||
      after.description !== row.description
    ) {
      changes.push(updated("shared_items", row, { ...after, updatedAt: now }));
    }
  }
  return changes;
}

/**
 * A shared item that undo or redo brings back, with its transaction's date and payee as they are now, and the shared
 * category that goes with its line's category now, as if it had stayed shared. `categoryThen` is the category the line
 * had when the item was saved; without it, the shared category stays. The item itself when nothing differs.
 */
export function sharedItemNow(
  item: s.SharedItem,
  transaction: { date: string; description: string },
  line: Categorised,
  categoryThen: string | null | undefined,
  matches: CategoryMatches,
  now: number,
): s.SharedItem {
  const sharedCategoryId =
    categoryThen === undefined
      ? item.sharedCategoryId
      : sharedCategoryAfter(
          { ...item, state: stateOf(item.tabId === null ? null : "open") },
          { before: { categoryId: categoryThen }, after: line },
          matches,
        );
  const { date, description } = transaction;
  if (date === item.date && description === item.description && sharedCategoryId === item.sharedCategoryId) return item;
  return { ...item, date, description, sharedCategoryId, updatedAt: now };
}

/** The changes to the shared items of transactions being deleted (their lines stay, marked by the transaction). */
export function sharedChangesForDelete(items: readonly ItemWithState[]): RowChange[] {
  return items.map((item) => {
    const { state: _state, ...row } = item;
    refuseLocked(item, "This transaction");
    return deleted("shared_items", row);
  });
}

type SettledTransaction = Pick<s.Transaction, "id" | "source">;

/** Finds what these were settled at, for `refuseSettled`. Null when none is from settling up. */
export function settledRead(db: Db, transactions: readonly SettledTransaction[]) {
  const ids = transactions.filter((t) => t.source === "settlement").map((t) => t.id);
  if (ids.length === 0) return null;
  return db
    .select({ amount: s.settlementLegs.amount })
    .from(s.settlementLegs)
    .innerJoin(s.settlements, eq(s.settlements.id, s.settlementLegs.settlementId))
    .where(and(among(s.settlementLegs.transactionId, ids), eq(s.settlements.status, "done")));
}

/**
 * Refuses to delete a settlement's own transaction, make it a transfer or change its amount, which would leave the
 * other plan's as it was: undoing the settlement changes both. `what` finishes the sentence. The amount it was
 * settled at is always allowed.
 */
export function refuseSettled(
  legs: readonly { amount: number }[],
  transactions: readonly SettledTransaction[],
  what: string,
  newAmount?: number,
) {
  if (legs.every((leg) => leg.amount === newAmount)) return;
  throw conflict(
    "settlement_transaction",
    `${transactions.length === 1 ? "This transaction is" : "One of these transactions is"} from settling up, so ${what}. Undo the settlement on the Settle up screen instead.`,
  );
}

export async function refuseSettlementChange(
  db: Db,
  transactions: readonly SettledTransaction[],
  what: string,
  newAmount?: number,
) {
  refuseSettled((await settledRead(db, transactions)) ?? [], transactions, what, newAmount);
}

export interface ShareInput {
  lineIds: string[];
  /** The payer's own share; the pair's usual split when left out. */
  payerShareBps?: number | undefined;
  /** Only for one line: share part of it. The whole line when left out. */
  sharedAmount?: number | undefined;
}

/** The changes that tick lines as shared (To share). Lines already shared are left as they are. */
export async function shareChanges(db: Db, plan: s.Plan, now: number, input: ShareInput) {
  const pair = await pairOfPlan(db, plan.id);
  if (!pair)
    throw invalid("not_sharing", `${plan.name} doesn't share expenses with another plan yet. Set it up in Settings.`);
  if (input.payerShareBps !== undefined && !validateShareBps(input.payerShareBps))
    throw invalid("share_invalid", "A share is between 0% and 100%.");
  if (input.sharedAmount !== undefined && input.lineIds.length !== 1)
    throw invalid("one_line_only", "Share part of one line at a time.");
  const ids = [...new Set(input.lineIds)];
  const rows: { line: s.TransactionLine; transaction: s.Transaction; account: s.Account; payee: string | null }[] = [];
  for (const part of chunks(ids)) {
    rows.push(
      ...(await db
        .select({ line: s.transactionLines, transaction: s.transactions, account: s.accounts, payee: s.payees.name })
        .from(s.transactionLines)
        .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
        .innerJoin(s.accounts, eq(s.accounts.id, s.transactions.accountId))
        .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
        .where(and(inArray(s.transactionLines.id, part), checked(s.transactionLines.planId, plan.id)))),
    );
  }
  if (rows.length !== ids.length) throw notFound("line_not_found", "One of these lines isn't in the plan.");
  const already = new Set((await itemsOnLines(db, ids)).map((i) => i.lineId));
  const matches = matchesFrom(await matchesRead(db, plan.id));
  const payerShareBps =
    input.payerShareBps ??
    usualShareOf({ usualSplitPlanId: pair.usualSplitPlanId, usualSplitBps: pair.usualSplitBps }, plan.id);

  const changes: RowChange[] = [];
  for (const { line, transaction, account, payee } of rows) {
    if (already.has(line.id)) continue;
    if (transaction.deletedAt) throw notFound("transaction_not_found", "This transaction was deleted.");
    if (transaction.transferTransactionId)
      throw invalid("is_transfer", "A transfer between your own accounts isn't spending, so it can't be shared.");
    refuseTrackingShare(account);
    if (line.amount === 0) throw invalid("shared_amount_zero", "A line of zero has nothing to share.");
    const original = costOf(line.amount);
    const sharedAmount = input.sharedAmount ?? original;
    checkPart(original, sharedAmount);
    const item: s.SharedItem = {
      id: newId(now),
      sharingPairId: pair.id,
      lineId: line.id,
      payerPlanId: plan.id,
      date: transaction.date,
      description: payee ?? transaction.memo ?? "",
      originalAmount: original,
      sharedAmount,
      payerShareBps,
      sharedCategoryId: matchOf(matches, line.categoryId),
      tabId: null,
      ...stamp(now),
    };
    changes.push(created("shared_items", item));
  }
  return { changes, lineCategories: categoriesOf(rows.map((r) => r.line)) };
}

/** The category each line has, for a recipe. */
export const categoriesOf = (lines: readonly Pick<s.TransactionLine, "id" | "categoryId">[]): LineCategories =>
  Object.fromEntries(lines.map((l) => [l.id, l.categoryId]));

/** "$89.80 at Meat & Bread", or "2 lines at Costco" when they're all from there. */
function describeItems(changes: readonly RowChange[], currency: string): string {
  const items = changes.map((c) => (c.after ?? c.before) as s.SharedItem);
  const [first] = items;
  const where =
    first?.description && items.every((i) => i.description === first.description) ? ` at ${first.description}` : "";
  return `${first && items.length === 1 ? formatMoney(cents(Math.abs(first.originalAmount)), currency) : `${items.length} lines`}${where}`;
}

/** Ticks lines as shared (To share). */
export function shareLines(ctx: WriteContext, input: ShareInput) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const { changes, lineCategories } = await shareChanges(db, plan, now, input);
    return {
      value: { shared: changes.length },
      changes,
      lineCategories,
      action: "shared.tick",
      summary: `Marked ${describeItems(changes, plan.currency)} as shared`,
    };
  });
}

/** The changes that untick items; one on a tab or settled is refused. */
export function unshareChanges(items: readonly (s.SharedItem & { state: SharedState })[]): RowChange[] {
  return items.map((item) => {
    const { state: _state, ...row } = item;
    refuseLocked(item, "This line");
    return deleted("shared_items", row);
  });
}

/** Unticks lines: To share items go; items on a tab or settled are refused. */
export function unshareLines(ctx: WriteContext, lineIds: string[]) {
  return runWrite(ctx, async ({ db, plan }) => {
    const { items, lines } = await together(db, {
      items: itemsRead(db, among(s.sharedItems.lineId, lineIds)),
      lines: db
        .select({ id: s.transactionLines.id, categoryId: s.transactionLines.categoryId })
        .from(s.transactionLines)
        .where(and(among(s.transactionLines.id, lineIds), checked(s.transactionLines.planId, plan.id))),
    });
    const changes = unshareChanges(itemsFrom(items).filter((i) => i.payerPlanId === plan.id));
    return {
      value: { unshared: changes.length },
      changes,
      lineCategories: categoriesOf(lines),
      action: "shared.untick",
      summary: `Marked ${describeItems(changes, plan.currency)} as not shared`,
    };
  });
}

/** Changes a shared item's split or shared part. A settled item can't change. */
export function updateSharedItem(
  ctx: WriteContext,
  itemId: string,
  input: {
    payerShareBps?: number | undefined;
    sharedAmount?: number | undefined;
    sharedCategoryId?: string | null | undefined;
  },
) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const [found] = await db
      .select({ item: s.sharedItems, tabStatus: s.tabs.status })
      .from(s.sharedItems)
      .leftJoin(s.tabs, eq(s.tabs.id, s.sharedItems.tabId))
      .where(eq(s.sharedItems.id, itemId));
    // Either plan in the pair can change an item (product plan §6.3).
    const pair = found ? await pairOfPlan(db, plan.id, found.item.sharingPairId) : null;
    if (!found || !pair) throw notFound("shared_item_not_found", "This shared item isn't shared with this plan.");
    const item = found.item;
    if (stateOf(found.tabStatus) === "settled")
      throw conflict("shared_settled", "This item is already settled. Undo the settlement to change it.");
    if (input.payerShareBps !== undefined && !validateShareBps(input.payerShareBps))
      throw invalid("share_invalid", "A share is between 0% and 100%.");
    if (input.sharedAmount !== undefined) checkPart(item.originalAmount, input.sharedAmount);
    if (input.sharedCategoryId) {
      const category = await db.query.sharedCategories.findFirst({
        where: and(
          eq(s.sharedCategories.id, input.sharedCategoryId),
          eq(s.sharedCategories.householdId, pair.householdId),
        ),
      });
      if (!category) throw notFound("shared_category_not_found", "This shared category doesn't exist.");
      if (category.archived && category.id !== item.sharedCategoryId)
        throw conflict("shared_category_archived", `The shared category ${category.name} was removed.`);
    }
    if (input.sharedCategoryId === null && item.tabId)
      throw invalid("shared_category_required", "An item on a tab needs a shared category.");
    const after: s.SharedItem = {
      ...item,
      payerShareBps: input.payerShareBps ?? item.payerShareBps,
      sharedAmount: input.sharedAmount ?? item.sharedAmount,
      sharedCategoryId: input.sharedCategoryId === undefined ? item.sharedCategoryId : input.sharedCategoryId,
      updatedAt: now,
    };
    const payer =
      item.payerPlanId === plan.id
        ? plan.personName
        : ((await db.query.plans.findFirst({ where: eq(s.plans.id, item.payerPlanId) }))?.personName ?? "the payer");
    const split = after.payerShareBps === FULL_BPS / 2 ? "50/50" : `${after.payerShareBps / 100}% for ${payer}`;
    const where = item.description ? ` at ${item.description}` : "";
    return {
      value: after,
      changes: [updated("shared_items", item, after)],
      action: "shared.update",
      summary: `Changed a shared ${formatMoney(cents(Math.abs(after.sharedAmount)), plan.currency)}${where} (${split})`,
    };
  });
}

/** Finds what's needed to share a new line, for `shareContextFrom`. Not run yet, so it can be read together with other things. */
export const shareContextReads = (db: Db, planId: string) => ({
  pairs: pairsRead(db, planId),
  mappings: matchesRead(db, planId),
});

/** The plan's pair, its usual share and its category mappings. Null when it doesn't share, or with more than one plan. */
export function shareContextFrom({ pairs, mappings }: Found<ReturnType<typeof shareContextReads>>, planId: string) {
  const [pair] = pairs;
  if (!pair || pairs.length > 1) return null;
  return {
    pair,
    usualShare: usualShareOf({ usualSplitPlanId: pair.usualSplitPlanId, usualSplitBps: pair.usualSplitBps }, planId),
    matches: matchesFrom(mappings),
  };
}

/** The To share item for the whole of a new line, at the usual split. */
function newSharedItem(
  context: NonNullable<ReturnType<typeof shareContextFrom>>,
  line: Pick<s.TransactionLine, "id" | "amount" | "categoryId">,
  transaction: Pick<s.Transaction, "date" | "planId">,
  description: string,
  now: number,
): s.SharedItem {
  return {
    id: newId(now),
    sharingPairId: context.pair.id,
    lineId: line.id,
    payerPlanId: transaction.planId,
    date: transaction.date,
    description,
    originalAmount: costOf(line.amount),
    sharedAmount: costOf(line.amount),
    payerShareBps: context.usualShare,
    sharedCategoryId: matchOf(context.matches, line.categoryId),
    tabId: null,
    ...stamp(now),
  };
}

/** The To share items for a transaction that's shared as it's added: the whole of each line, at the usual split. */
export function sharedItemsForNew(
  context: ReturnType<typeof shareContextFrom>,
  plan: s.Plan,
  account: s.Account,
  transaction: s.Transaction,
  lines: readonly s.TransactionLine[],
  description: string,
  now: number,
): RowChange[] {
  if (!context)
    throw invalid("not_sharing", `${plan.name} doesn't share expenses with another plan yet. Set it up in Settings.`);
  refuseTrackingShare(account);
  const shared = lines.filter((l) => l.amount !== 0);
  if (shared.length === 0) throw invalid("shared_amount_zero", "A transaction of zero has nothing to share.");
  return shared.map((l) => created("shared_items", newSharedItem(context, l, transaction, description, now)));
}

/**
 * An item that isn't settled, following its transaction: a whole-line share stays whole, a part stays while it still
 * fits, and a line of zero has nothing to share, so its item goes.
 */
function itemFollowing(
  row: s.SharedItem,
  lineAmount: number,
  transaction: { date: string; description?: string },
  now: number,
): RowChange {
  const original = costOf(lineAmount);
  if (original === 0) return deleted("shared_items", row);
  const fits = Math.sign(row.sharedAmount) === Math.sign(original) && Math.abs(row.sharedAmount) <= Math.abs(original);
  const sharedAmount = row.sharedAmount === row.originalAmount || !fits ? original : row.sharedAmount;
  return updated("shared_items", row, {
    ...row,
    ...transaction,
    originalAmount: original,
    sharedAmount,
    updatedAt: now,
  });
}

/** A transaction's payee, or its memo without one, as its shared items have it. */
const descriptionNow = sql<string>`coalesce(${s.payees.name}, ${s.transactions.memo}, '')`;

/**
 * Finds the items on a tab that no longer match their transaction since it was settled, for `reopenedItemChanges`:
 * it has another amount, date or payee, or is gone. Not run yet, so it can be read together with other things.
 */
export const leftBehindRead = (db: Db, onTab: SQL) =>
  db
    .select({
      item: s.sharedItems,
      lineAmount: s.transactionLines.amount,
      date: sql<string>`${s.transactions.date}`.as("transaction_date"),
      description: descriptionNow.as("description_now"),
      deletedAt: s.transactions.deletedAt,
    })
    .from(s.sharedItems)
    .innerJoin(s.transactionLines, eq(s.transactionLines.id, s.sharedItems.lineId))
    .innerJoin(s.transactions, eq(s.transactions.id, s.transactionLines.transactionId))
    .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
    .where(
      and(
        onTab,
        or(
          ne(s.sharedItems.originalAmount, sql`-${s.transactionLines.amount}`),
          ne(s.sharedItems.date, s.transactions.date),
          ne(s.sharedItems.description, descriptionNow),
          isNotNull(s.transactions.deletedAt),
        ),
      ),
    );

/** What changed while a tab was settled, for its items to follow once it's open again. */
export const reopenedItemChanges = (found: Awaited<ReturnType<typeof leftBehindRead>>, now: number): RowChange[] =>
  found.map(({ item, lineAmount, date, description, deletedAt }) =>
    deletedAt === null ? itemFollowing(item, lineAmount, { date, description }, now) : deleted("shared_items", item),
  );

/**
 * Shared items that follow what the bank changed. The bank's data isn't refused: an item follows its line's
 * amount and its transaction's date unless it's settled (the settlement stays as it was, until it's undone),
 * and a transaction the bank removed takes its unsettled items with it, off their tab too.
 */
export async function sharedChangesFromBank(db: Db, changes: readonly RowChange[], now: number): Promise<RowChange[]> {
  const amounts = new Map<string, number>();
  const dates = new Map<string, string>();
  const removed = new Set<string>();
  const changed = new Set<string>();
  for (const change of changes) {
    if (!change.before || !change.after) continue;
    if (change.table === "transaction_lines" && change.before.amount !== change.after.amount) {
      amounts.set(change.after.id, change.after.amount);
      changed.add(change.after.transactionId);
    }
    if (change.table === "transactions") {
      const { id, date, deletedAt } = change.after;
      if (!change.before.deletedAt && deletedAt) removed.add(id);
      else if (change.before.date !== date) dates.set(id, date);
      else continue;
      changed.add(id);
    }
  }
  if (changed.size === 0) return [];
  const items = await db
    .select({ item: s.sharedItems, tabStatus: s.tabs.status, transactionId: s.transactionLines.transactionId })
    .from(s.transactionLines)
    .innerJoin(s.sharedItems, eq(s.sharedItems.lineId, s.transactionLines.id))
    .leftJoin(s.tabs, eq(s.tabs.id, s.sharedItems.tabId))
    .where(among(s.transactionLines.transactionId, [...changed]));
  return items.flatMap(({ item, tabStatus, transactionId }) => {
    if (stateOf(tabStatus) === "settled") return [];
    if (removed.has(transactionId)) return [deleted("shared_items", item)];
    const amount = amounts.get(item.lineId);
    const date = dates.get(transactionId);
    if (amount === undefined && date === undefined) return [];
    return [itemFollowing(item, amount ?? -item.originalAmount, { date: date ?? item.date }, now)];
  });
}
