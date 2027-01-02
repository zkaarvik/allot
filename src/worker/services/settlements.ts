/**
 * Settling a tab (product plan §6.4, technical design §11): the preview, the settlement itself (one
 * transaction in each plan, both plans' revisions claimed in one batch), and undoing it.
 *
 * Each plan's transaction goes in its settlement account, payee "Settle up: <other person>", with one
 * line per shared category through the plan's settlement mapping. The owed plan gets inflows, the
 * other outflows, and B's lines are the exact negation of A's (`domain/settlement.ts`).
 */
import { and, eq, gte, inArray, isNotNull, isNull, lte, max, min, type SQL, sql } from "drizzle-orm";
import { cents, type Cents, formatMoney } from "../../domain/money";
import { MATCH_DAYS } from "../../domain/bank/apply";
import { addDays, daysBetween } from "../../domain/dates";
import { monthOf } from "../../domain/months";
import { cleanName } from "../../domain/bankNames";
import {
  combineByTarget,
  computeSettlement,
  legAmount,
  legLines,
  type SettlementResult,
  type Side,
} from "../../domain/settlement";
import { sameName } from "../../domain/words";
import * as s from "../../db/schema";
import { waitsForApproval } from "../chunks";
import type { Db } from "../env";
import { mappingsOf, targetsFrom } from "../queries/owed";
import { type Found, together } from "../together";
import { created, deleted, type RowChange, updated } from "./changes";
import { conflict, invalid, notFound } from "./errors";
import { followingRead, refuseIfFollowing } from "./followYnab";
import { payeeFrom, payeeRead, stamp } from "./lookups";
import { leftBehindRead, pairsRead, reopenedItemChanges, requiredPair, requirePair } from "./sharedItems";
import { refuseClosedBalances } from "./transactions";
import {
  newId,
  otherPlanFrom,
  otherPlanReads,
  type Planned,
  runWrite,
  type WriteContext,
  type WriteScope,
} from "./write";

type PlanRow = Pick<s.Plan, "id" | "name" | "personName" | "settlementAccountId">;

export interface PreviewLine {
  sharedCategoryIds: string[];
  categoryId: string;
  categoryName: string;
  amount: Cents;
}

export interface PreviewLeg {
  planId: string;
  personName: string;
  accountId: string | null;
  accountName: string | null;
  payee: string;
  /** Positive: money comes in. */
  amount: Cents;
  lines: PreviewLine[];
}

export interface SettlementPreview {
  tabId: string;
  tabName: string;
  result: SettlementResult;
  /** Plan A's, then plan B's. */
  legs: [PreviewLeg, PreviewLeg];
  /** What stops settling, in words, with the plan it's in (null: the tab itself) and the choice that fixes it there. Empty when it can go ahead. */
  problems: {
    planId: string | null;
    text: string;
    fix?: { kind: "category"; sharedCategoryId: string } | { kind: "account" };
  }[];
}

/** What a settlement keeps of what it settled, so it can be shown as it was then. */
interface SettlementSnapshot {
  result: SettlementResult;
  legs: PreviewLeg[];
  itemIds: string[];
}

const sideOf = (pair: s.SharingPair, planId: string): Side => (planId === pair.planAId ? "A" : "B");

/** "Riley owes Sam $3.38", or "All square". */
export function owesText(result: SettlementResult, a: PlanRow, b: PlanRow, currency: string): string {
  if (!result.transfer) return "All square";
  const from = result.transfer.from === "A" ? a : b;
  const to = result.transfer.to === "A" ? a : b;
  return `${from.personName} owes ${to.personName} ${formatMoney(result.transfer.amount, currency)}`;
}

/** The items on one of the pair's tabs. */
export const onTab = (pair: s.SharingPair, tabId: string) =>
  and(eq(s.sharedItems.sharingPairId, pair.id), eq(s.sharedItems.tabId, tabId));

/** The pair a tab is in, as a subquery: `tabId` can be one too. */
const pairOfTab = (tabId: string | SQL) => sql`(select sharing_pair_id from tabs where id = ${tabId})`;

/** Both plans of a tab's pair, as a subquery for `IN`. */
const plansOfTab = (tabId: string | SQL) =>
  sql`(select plan_a_id from sharing_pairs where id = ${pairOfTab(tabId)}
    union all select plan_b_id from sharing_pairs where id = ${pairOfTab(tabId)})`;

/** The plan this one shares a tab with, as a subquery. */
const otherPlanOfTab = (planId: string, tabId: string | SQL) =>
  sql`(select case plan_a_id when ${planId} then plan_b_id else plan_a_id end from sharing_pairs where id = ${pairOfTab(tabId)})`;

/** All that `tabToSettle` and `buildPreview` need, for one trip to the database. */
const previewReads = (db: Db, planId: string, tabId: string) => ({
  pairs: pairsRead(db, planId),
  tab: db.select().from(s.tabs).where(eq(s.tabs.id, tabId)),
  items: db
    .select()
    .from(s.sharedItems)
    .where(and(eq(s.sharedItems.sharingPairId, pairOfTab(tabId)), eq(s.sharedItems.tabId, tabId))),
  plans: db
    .select({
      id: s.plans.id,
      name: s.plans.name,
      personName: s.plans.personName,
      settlementAccountId: s.plans.settlementAccountId,
      // Named, because a batch can't have two columns called `name`.
      accountName: sql<string | null>`${s.accounts.name}`.as("account_name"),
      accountClosed: s.accounts.closed,
    })
    .from(s.plans)
    .leftJoin(s.accounts, eq(s.accounts.id, s.plans.settlementAccountId))
    .where(inArray(s.plans.id, plansOfTab(tabId))),
  sharedCategories: db
    .select({ id: s.sharedCategories.id, name: s.sharedCategories.name })
    .from(s.sharedCategories)
    .where(
      eq(s.sharedCategories.householdId, sql`(select household_id from sharing_pairs where id = ${pairOfTab(tabId)})`),
    ),
  mappings: mappingsOf(db, plansOfTab(tabId)),
});
type PreviewFound = Found<ReturnType<typeof previewReads>>;

/** The tab `previewReads` found, refused unless it's this plan's and open. */
function tabToSettle(found: PreviewFound, plan: s.Plan) {
  const pair = requiredPair(found.pairs, plan);
  const [tab] = found.tab;
  if (tab?.sharingPairId !== pair.id) throw notFound("tab_not_found", "This tab doesn't exist.");
  if (tab.status !== "open") throw conflict("tab_closed", `${tab.name} is already settled.`);
  return { pair, tab };
}

function buildPreview(
  { items, plans, sharedCategories, mappings }: PreviewFound,
  pair: s.SharingPair,
  tab: s.Tab,
): SettlementPreview {
  const problems: SettlementPreview["problems"] = [];
  if (items.length === 0) problems.push({ planId: null, text: `${tab.name} has nothing on it to settle.` });
  if (items.some((i) => i.sharedCategoryId === null))
    problems.push({ planId: null, text: "Every item needs a shared category." });
  const result = computeSettlement(
    items
      .filter((i) => i.sharedCategoryId !== null)
      .map((i) => ({
        payer: sideOf(pair, i.payerPlanId),
        categoryId: i.sharedCategoryId!,
        sharedAmount: cents(i.sharedAmount),
        payerShareBps: i.payerShareBps,
      })),
  );
  const sharedNames = new Map(sharedCategories.map((c) => [c.id, c.name]));
  const legOf = (side: Side): PreviewLeg => {
    const plan = plans.find((p) => p.id === (side === "A" ? pair.planAId : pair.planBId))!;
    const other = plans.find((p) => p.id !== plan.id)!;
    const raw = legLines(result, side);
    const targets = targetsFrom(
      mappings.filter((m) => m.planId === plan.id),
      raw.map((l) => l.categoryId),
    );
    for (const { categoryId } of raw.filter((l) => !targets.has(l.categoryId))) {
      problems.push({
        planId: plan.id,
        fix: { kind: "category", sharedCategoryId: categoryId },
        text: `In ${plan.name}, choose a category for ${sharedNames.get(categoryId) ?? "a shared category"} settlements.`,
      });
    }
    const accountId = plan.accountName && !plan.accountClosed ? plan.settlementAccountId : null;
    if (raw.length > 0 && !accountId)
      problems.push({
        planId: plan.id,
        fix: { kind: "account" },
        text: `In ${plan.name}, choose a settlement account.`,
      });
    const combined = combineByTarget(
      raw
        .filter((l) => targets.has(l.categoryId))
        .map((l) => ({ target: targets.get(l.categoryId)!.categoryId, amount: l.amount })),
    );
    return {
      planId: plan.id,
      personName: plan.personName,
      accountId,
      accountName: accountId ? plan.accountName : null,
      payee: `Settle up: ${other.personName}`,
      amount: legAmount(result, side),
      lines: combined.map((line) => ({
        categoryId: line.target,
        categoryName: [...targets.values()].find((t) => t.categoryId === line.target)!.name,
        sharedCategoryIds: raw
          .filter((l) => targets.get(l.categoryId)?.categoryId === line.target)
          .map((l) => l.categoryId),
        amount: line.amount,
      })),
    };
  };
  const legs: SettlementPreview["legs"] = [legOf("A"), legOf("B")];
  return { tabId: tab.id, tabName: tab.name, result, legs, problems };
}

/** What settling a tab would do, for the confirmation step. */
export async function settlementPreview(db: Db, plan: s.Plan, tabId: string): Promise<SettlementPreview> {
  const found = await together(db, previewReads(db, plan.id, tabId));
  const { pair, tab } = tabToSettle(found, plan);
  return buildPreview(found, pair, tab);
}

/** A settlement still in place, from what it kept: each plan's account and categories are named as they were then. */
export async function settlementDetails(db: Db, plan: s.Plan, settlementId: string) {
  const pair = await requirePair(db, plan);
  const [row] = await db
    .select({
      id: s.settlements.id,
      tabId: s.tabs.id,
      tabName: s.tabs.name,
      settledAt: s.settlements.createdAt,
      status: s.settlements.status,
      snapshot: s.settlements.snapshot,
    })
    .from(s.settlements)
    .innerJoin(s.tabs, eq(s.tabs.id, s.settlements.tabId))
    .where(and(eq(s.settlements.id, settlementId), eq(s.tabs.sharingPairId, pair.id)));
  if (!row) throw notFound("settlement_not_found", "This settlement isn't shared with this plan.");
  if (row.status !== "done") throw conflict("already_undone", "This settlement has been undone.");
  const { result, legs } = row.snapshot as SettlementSnapshot;
  // The items stay on the settled tab, so their dates say which spending it covered.
  const [dates] = await db
    .select({ from: min(s.sharedItems.date), to: max(s.sharedItems.date) })
    .from(s.sharedItems)
    .where(onTab(pair, row.tabId));
  const spending = dates?.from && dates.to ? { from: dates.from, to: dates.to } : null;
  return { id: row.id, tabName: row.tabName, settledAt: row.settledAt, spending, result, legs };
}

/** How far back an e-Transfer already in the bank can be and still be taken as this settlement's (ahead: sync's `MATCH_DAYS`). */
export const WAITING_DAYS = 14;

/** What `legChanges` needs for a settlement's transaction in one plan: nothing when there's none to make. */
function legReads(db: Db, leg: PreviewLeg, today: string) {
  if (leg.lines.length === 0) return { payee: null, waiting: null, lines: null };
  const { waiting, lines } = waitingReads(db, leg.planId, leg.accountId!, leg.amount, today);
  return { payee: payeeRead(db, leg.planId, leg.payee), waiting, lines };
}

/** The bank and file transactions `waitingTransaction` picks from, and their lines. */
function waitingReads(db: Db, planId: string, accountId: string, amount: number, today: string) {
  const which = and(
    eq(s.transactions.planId, planId),
    eq(s.transactions.accountId, accountId),
    eq(s.transactions.amount, amount),
    waitsForApproval,
    inArray(s.transactions.source, ["bank", "file"]),
    isNotNull(s.transactions.externalId),
    isNull(s.transactions.transferTransactionId),
    isNull(s.transactions.deletedAt),
    gte(s.transactions.date, addDays(today, -WAITING_DAYS)),
    lte(s.transactions.date, addDays(today, MATCH_DAYS)),
  );
  return {
    waiting: db.select().from(s.transactions).where(which),
    lines: db
      .select()
      .from(s.transactionLines)
      .where(
        inArray(
          s.transactionLines.transactionId,
          db.select({ id: s.transactions.id }).from(s.transactions).where(which),
        ),
      ),
  };
}

/**
 * A bank or file transaction already waiting in the settlement account with exactly the leg's amount and
 * nothing categorized: the e-Transfer arrived before the settling (sent early, or kept when a settlement
 * was undone and settled again). The nearest date wins.
 */
function waitingTransaction(rows: s.Transaction[], lines: s.TransactionLine[], today: string) {
  const open = rows
    .filter((r) => lines.every((l) => l.transactionId !== r.id || l.categoryId === null))
    .sort(
      (x, y) => Math.abs(daysBetween(x.date, today)) - Math.abs(daysBetween(y.date, today)) || (x.id < y.id ? -1 : 1),
    );
  const row = open[0];
  return row ? { row, lines: lines.filter((l) => l.transactionId === row.id) } : null;
}

function legChanges(
  scope: Pick<WriteScope, "now" | "today" | "user">,
  planId: string,
  leg: PreviewLeg,
  payeeId: string | null,
  waiting: { row: s.Transaction; lines: s.TransactionLine[] } | null,
) {
  const bank = waiting?.row;
  const date = bank?.date ?? scope.today;
  const transaction: s.Transaction = {
    id: newId(scope.now),
    planId,
    accountId: leg.accountId!,
    date,
    amount: leg.amount,
    payeeId,
    payeeRaw: bank?.payeeRaw ?? null,
    memo: null,
    status: bank?.status ?? "posted",
    cleared: bank?.cleared ?? "uncleared",
    needsReview: false,
    transferTransactionId: null,
    scheduledId: null,
    source: "settlement",
    externalId: bank?.externalId ?? null,
    pendingExternalId: bank?.pendingExternalId ?? null,
    connectionAccountId: bank?.connectionAccountId ?? null,
    vanishedAt: null,
    deletedAt: null,
    createdBy: scope.user.id,
    ...stamp(scope.now),
  };
  const lines: s.TransactionLine[] = leg.lines.map((line) => ({
    id: newId(scope.now),
    transactionId: transaction.id,
    planId,
    categoryId: line.categoryId,
    amount: line.amount,
    memo: null,
    month: monthOf(date),
    ...stamp(scope.now),
  }));
  // The waiting copy goes, and with it its link to the bank, which the settlement transaction now holds.
  const absorbed: RowChange[] = bank
    ? [
        ...waiting.lines.map((l) => deleted("transaction_lines", l)),
        updated("transactions", bank, {
          ...bank,
          externalId: null,
          pendingExternalId: null,
          connectionAccountId: null,
          deletedAt: scope.now,
          updatedAt: scope.now,
        }),
      ]
    : [];
  return {
    transaction,
    matched: bank !== undefined,
    changes: [...absorbed, created("transactions", transaction), ...lines.map((l) => created("transaction_lines", l))],
  };
}

/**
 * Settles a tab: a transaction in each plan, the settlement and its legs, the tab closed. `netA` is what
 * the preview showed (B owes A), so a tab changed in the meantime is refused rather than settled unseen.
 */
export function settleTab(ctx: WriteContext, tabId: string, input: { netA: number }) {
  const reads = {
    ...previewReads(ctx.db, ctx.planId, tabId),
    ...otherPlanReads(ctx.db, otherPlanOfTab(ctx.planId, tabId)),
    imports: followingRead(ctx.db, plansOfTab(tabId)),
    attempts: ctx.db
      .select({ last: max(s.settlements.attempt) })
      .from(s.settlements)
      .where(eq(s.settlements.tabId, tabId)),
  };
  const build = async (
    scope: WriteScope<typeof reads>,
  ): Promise<Planned<{ settlementId: string; matched: number }>> => {
    const { db, plan, now, user, found } = scope;
    const { pair, tab } = tabToSettle(found, plan);
    const preview = buildPreview(found, pair, tab);
    if (preview.problems.length > 0) throw invalid("settle_blocked", preview.problems.map((p) => p.text).join(" "));
    if (preview.result.netA !== input.netA)
      throw conflict("settlement_changed", `${tab.name} changed since you looked. Check the amounts again.`);

    const other = otherPlanFrom(found);
    // A settlement adds transactions to both plans, which YNAB doesn't have.
    for (const p of [plan, other.plan]) refuseIfFollowing(found.imports, p, "settling up waits");

    const settlement: s.Settlement = {
      id: newId(now),
      tabId: tab.id,
      attempt: (found.attempts[0]?.last ?? 0) + 1,
      status: "done",
      snapshot: {
        result: preview.result,
        legs: preview.legs,
        itemIds: found.items.map((i) => i.id),
      } satisfies SettlementSnapshot,
      createdBy: user.id,
      ...stamp(now),
    };
    const mine: RowChange[] = [];
    const theirs: RowChange[] = [];
    const legRows: { planId: string; changes: RowChange[]; leg: s.SettlementLeg }[] = [];
    let matched = 0;
    const [legA, legB] = preview.legs;
    const [a, b] = [legReads(db, legA, scope.today), legReads(db, legB, scope.today)];
    const inPlans = await together(db, {
      payeeA: a.payee,
      waitingA: a.waiting,
      linesA: a.lines,
      payeeB: b.payee,
      waitingB: b.waiting,
      linesB: b.lines,
    });
    for (const [leg, payees, rows, lines] of [
      [legA, inPlans.payeeA, inPlans.waitingA, inPlans.linesA],
      [legB, inPlans.payeeB, inPlans.waitingB, inPlans.linesB],
    ] as const) {
      if (leg.lines.length === 0) continue;
      const changes = leg.planId === plan.id ? mine : theirs;
      const payee = payeeFrom(payees, leg.planId, leg.payee, now);
      const waiting = waitingTransaction(rows, lines, scope.today);
      const built = legChanges(scope, leg.planId, leg, payee.payeeId, waiting);
      if (built.matched) matched++;
      changes.push(...payee.changes, ...built.changes);
      legRows.push({
        planId: leg.planId,
        changes,
        leg: {
          settlementId: settlement.id,
          planId: leg.planId,
          transactionId: built.transaction.id,
          accountId: leg.accountId!,
          amount: leg.amount,
        },
      });
    }
    mine.push(
      created("settlements", settlement),
      updated("tabs", tab, { ...tab, status: "closed", closedAt: now, closedBy: user.id, updatedAt: now }),
    );
    for (const { changes, leg } of legRows) changes.push(created("settlement_legs", leg));

    const [planA, planB] = pair.planAId === plan.id ? [plan, other.plan] : [other.plan, plan];
    const owes = owesText(preview.result, planA, planB, plan.currency);
    const note = matched > 0 ? `; matched the e-Transfer${matched === 1 ? "" : "s"} already in the bank` : "";
    return {
      value: { settlementId: settlement.id, matched },
      changes: mine,
      action: "settlement.settle",
      summary: `Settled the ${tab.name} tab: ${owes}${note}`,
      other: {
        ...other,
        changes: theirs,
        summary: `${plan.personName} settled the ${tab.name} tab: ${owes}${note}`,
      },
    };
  };
  return runWrite(ctx, build, reads);
}

/** What the bank calls a matched settlement transaction, as an import would name it, rather than "Settle up: …" or no payee. */
const bankPayee = (row: s.Transaction) =>
  cleanName(row.payeeRaw ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

/** The bank's side of a matched settlement transaction, as its own transaction waiting to be approved. */
function splitOutBank(row: s.Transaction, provider: string | undefined, payees: { id: string }[], now: number) {
  const payee = payeeFrom(payees, row.planId, bankPayee(row), now);
  const standalone: s.Transaction = {
    ...row,
    id: newId(now),
    payeeId: payee.payeeId,
    memo: null,
    needsReview: true,
    source: provider === "file" ? "file" : "bank",
    createdBy: null,
    ...stamp(now),
  };
  const line: s.TransactionLine = {
    id: newId(now),
    transactionId: standalone.id,
    planId: row.planId,
    categoryId: null,
    amount: row.amount,
    memo: null,
    month: monthOf(row.date),
    ...stamp(now),
  };
  return [...payee.changes, created("transactions", standalone), created("transaction_lines", line)];
}

/** All that undoing a settlement needs, for one trip to the database. */
function undoReads(db: Db, planId: string, settlementId: string) {
  const tabId = sql`(select tab_id from settlements where id = ${settlementId})`;
  const newerTab = and(
    eq(s.tabs.sharingPairId, pairOfTab(tabId)),
    eq(s.tabs.isDefault, true),
    eq(s.tabs.status, "open"),
  );
  const legTransactions = db
    .select({ id: s.settlementLegs.transactionId })
    .from(s.settlementLegs)
    .where(eq(s.settlementLegs.settlementId, settlementId));
  return {
    pairs: pairsRead(db, planId),
    settlement: db.select().from(s.settlements).where(eq(s.settlements.id, settlementId)),
    tab: db.select().from(s.tabs).where(eq(s.tabs.id, tabId)),
    ...otherPlanReads(db, otherPlanOfTab(planId, tabId)),
    transactions: db
      .select()
      .from(s.transactions)
      .where(and(inArray(s.transactions.id, legTransactions), isNull(s.transactions.deletedAt))),
    legAccounts: db
      .select()
      .from(s.accounts)
      .where(
        inArray(
          s.accounts.id,
          db
            .select({ id: s.transactions.accountId })
            .from(s.transactions)
            .where(inArray(s.transactions.id, legTransactions)),
        ),
      ),
    // Which bank, or a file, each one matched came from.
    providers: db
      .select({ connectionAccountId: s.connectionAccounts.id, provider: s.connections.provider })
      .from(s.connectionAccounts)
      .innerJoin(s.connections, eq(s.connections.id, s.connectionAccounts.connectionId))
      .where(
        inArray(
          s.connectionAccounts.id,
          db
            .select({ id: s.transactions.connectionAccountId })
            .from(s.transactions)
            .where(inArray(s.transactions.id, legTransactions)),
        ),
      ),
    newer: db.select().from(s.tabs).where(newerTab).limit(1),
    open: db
      .select({ id: s.tabs.id, name: s.tabs.name })
      .from(s.tabs)
      .where(and(eq(s.tabs.sharingPairId, pairOfTab(tabId)), eq(s.tabs.status, "open"))),
    onNewer: db
      .select()
      .from(s.sharedItems)
      .where(
        and(
          eq(s.sharedItems.sharingPairId, pairOfTab(tabId)),
          eq(s.sharedItems.tabId, sql`(${db.select({ id: s.tabs.id }).from(s.tabs).where(newerTab).limit(1)})`),
        ),
      ),
    leftBehind: leftBehindRead(
      db,
      and(eq(s.sharedItems.tabId, tabId), eq(s.sharedItems.sharingPairId, pairOfTab(tabId)))!,
    ),
    entry: settleEntryRead(db, tabId, settlementId),
  };
}

/**
 * Undoes a settlement from either plan: both transactions go (an e-Transfer already matched to one is
 * kept as its own transaction to approve), and the tab reopens with its items, which follow what the bank
 * changed since. When a new default tab was opened since, its items join the reopened one and it goes.
 */
export function undoSettlement(ctx: WriteContext, settlementId: string, options: { activityId?: string } = {}) {
  type Reads = ReturnType<typeof undoReads>;
  const build = async ({ db, plan, now, activityId, found }: WriteScope<Reads>): Promise<Planned<null>> => {
    const pair = requiredPair(found.pairs, plan);
    const [settlement] = found.settlement;
    const [tab] = found.tab;
    if (!settlement || tab?.sharingPairId !== pair.id)
      throw notFound("settlement_not_found", "This settlement isn't shared with this plan.");
    if (settlement.status !== "done") throw conflict("already_undone", "This settlement has already been undone.");

    // A new default tab goes when the one before it reopens, so its name is free.
    const newer = tab.isDefault ? found.newer[0] : undefined;
    const taken = found.open.find((t) => t.id !== newer?.id && sameName(t.name, tab.name));
    if (taken)
      throw conflict(
        "tab_exists",
        `Another open tab is called ${taken.name}. Rename that tab, then undo the settlement.`,
      );

    const other = otherPlanFrom(found);
    const matched = found.transactions.filter((t) => t.externalId !== null);
    // Named from the bank's text, which is only known now.
    const payees = await together(
      db,
      Object.fromEntries(matched.map((t) => [t.id, payeeRead(db, t.planId, bankPayee(t))])),
    );
    const mine: RowChange[] = [];
    const theirs: RowChange[] = [];
    for (const row of found.transactions) {
      const changes = row.planId === plan.id ? mine : theirs;
      const isMatched = matched.includes(row);
      if (isMatched) {
        const link = found.providers.find((p) => p.connectionAccountId === row.connectionAccountId);
        changes.push(...splitOutBank(row, link?.provider, payees[row.id] ?? [], now));
      }
      changes.push(
        updated("transactions", row, {
          ...row,
          ...(isMatched ? { externalId: null, pendingExternalId: null, connectionAccountId: null } : {}),
          deletedAt: now,
          updatedAt: now,
        }),
      );
    }
    refuseClosedBalances(found.legAccounts, [...mine, ...theirs]);
    const unmatched = matched.length;
    mine.push(updated("settlements", settlement, { ...settlement, status: "undone", updatedAt: now }));
    mine.push(updated("tabs", tab, { ...tab, status: "open", closedAt: null, closedBy: null, updatedAt: now }));
    mine.push(...reopenedItemChanges(found.leftBehind, now));
    if (newer) {
      for (const item of found.onNewer)
        mine.push(updated("shared_items", item, { ...item, tabId: tab.id, updatedAt: now }));
      mine.push(deleted("tabs", newer));
    }
    const note =
      unmatched > 0
        ? `; the e-Transfer${unmatched === 1 ? "" : "s"} it matched now wait${unmatched === 1 ? "s" : ""} to be approved`
        : "";
    const entry = options.activityId ?? found.entry[0]?.id;
    return {
      value: null,
      changes: mine,
      affectsAll: true,
      action: "settlement.undo",
      summary: `Undid the settlement of the ${tab.name} tab${note}`,
      undoable: false,
      other: {
        ...other,
        changes: theirs,
        summary: `${plan.personName} undid the settlement of the ${tab.name} tab${note}`,
      },
      extra: entry ? [db.update(s.activityLog).set({ undoneBy: activityId }).where(eq(s.activityLog.id, entry))] : [],
    };
  };
  return runWrite(ctx, build, undoReads(ctx.db, ctx.planId, settlementId));
}

/**
 * Finds the activity entry that settled this settlement, so undoing it from the Settle up screen marks it undone.
 * One write made both, at the same moment, so only the entries of that moment are read.
 */
const settleEntryRead = (db: Db, tabId: SQL, settlementId: string) =>
  db
    .select({ id: s.activityLog.id })
    .from(s.activityLog)
    .where(
      and(
        inArray(s.activityLog.planId, plansOfTab(tabId)),
        eq(s.activityLog.at, sql`(select created_at from settlements where id = ${settlementId})`),
        eq(s.activityLog.action, "settlement.settle"),
        isNull(s.activityLog.undoneBy),
        sql`${s.activityLog.undo} like ${`%${settlementId}%`}`,
      ),
    )
    .limit(1);
