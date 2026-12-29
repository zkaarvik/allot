/**
 * Settling a tab (product plan §6.4, technical design §11): the preview, the settlement itself (one
 * transaction in each plan, both plans' revisions claimed in one batch), and undoing it.
 *
 * Each plan's transaction goes in its settlement account, payee "Settle up: <other person>", with one
 * line per shared category through the plan's settlement mapping. The owed plan gets inflows, the
 * other outflows, and B's lines are the exact negation of A's (`domain/settlement.ts`).
 */
import { and, eq, gte, inArray, isNotNull, isNull, lte, max, min, sql } from "drizzle-orm";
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
import * as s from "../../db/schema";
import { waitsForApproval } from "../chunks";
import type { Db } from "../env";
import { settlementTargets } from "../queries/owed";
import { created, deleted, type RowChange, updated } from "./changes";
import { conflict, invalid, notFound } from "./errors";
import { refuseWhileFollowing } from "./followYnab";
import { payeeNamed, stamp } from "./lookups";
import { requirePair } from "./sharedItems";
import { newId, planRevision, runWrite, type WriteContext, type WriteScope } from "./write";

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
  legs: PreviewLeg[];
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

/** The items on one of the pair's tabs. The index is by pair, then tab: with the tab alone, every shared item is read. */
export const onTab = (pair: s.SharingPair, tabId: string) =>
  and(eq(s.sharedItems.sharingPairId, pair.id), eq(s.sharedItems.tabId, tabId));

async function buildPreview(
  db: Db,
  pair: s.SharingPair,
  tab: s.Tab,
): Promise<SettlementPreview & { items: s.SharedItem[] }> {
  const items = await db.select().from(s.sharedItems).where(onTab(pair, tab.id));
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
  const plans = await db
    .select({
      id: s.plans.id,
      name: s.plans.name,
      personName: s.plans.personName,
      settlementAccountId: s.plans.settlementAccountId,
      accountName: s.accounts.name,
      accountClosed: s.accounts.closed,
    })
    .from(s.plans)
    .leftJoin(s.accounts, eq(s.accounts.id, s.plans.settlementAccountId))
    .where(inArray(s.plans.id, [pair.planAId, pair.planBId]));
  const sharedNames = new Map(
    (
      await db
        .select({ id: s.sharedCategories.id, name: s.sharedCategories.name })
        .from(s.sharedCategories)
        .where(eq(s.sharedCategories.householdId, pair.householdId))
    ).map((c) => [c.id, c.name]),
  );
  const legs: PreviewLeg[] = [];
  for (const side of ["A", "B"] as const) {
    const plan = plans.find((p) => p.id === (side === "A" ? pair.planAId : pair.planBId))!;
    const other = plans.find((p) => p.id !== plan.id)!;
    const raw = legLines(result, side);
    const targets = await settlementTargets(
      db,
      plan.id,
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
    legs.push({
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
    });
  }
  return { tabId: tab.id, tabName: tab.name, result, legs, problems, items };
}

async function tabOfPair(db: Db, pair: s.SharingPair, tabId: string): Promise<s.Tab> {
  const tab = await db.query.tabs.findFirst({ where: and(eq(s.tabs.id, tabId), eq(s.tabs.sharingPairId, pair.id)) });
  if (!tab) throw notFound("tab_not_found", "This tab doesn't exist.");
  return tab;
}

/** What settling a tab would do, for the confirmation step. */
export async function settlementPreview(db: Db, plan: s.Plan, tabId: string): Promise<SettlementPreview> {
  const pair = await requirePair(db, plan);
  const tab = await tabOfPair(db, pair, tabId);
  if (tab.status !== "open") throw conflict("tab_closed", `${tab.name} is already settled.`);
  const { items: _items, ...preview } = await buildPreview(db, pair, tab);
  return preview;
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

/**
 * A bank or file transaction already waiting in the settlement account with exactly the leg's amount and
 * nothing categorized: the e-Transfer arrived before the settling (sent early, or kept when a settlement
 * was undone and settled again). The nearest date wins.
 */
async function waitingBankTransaction(db: Db, planId: string, accountId: string, amount: number, today: string) {
  const rows = await db
    .select()
    .from(s.transactions)
    .where(
      and(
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
      ),
    );
  if (rows.length === 0) return null;
  const lines = await db
    .select()
    .from(s.transactionLines)
    .where(
      inArray(
        s.transactionLines.transactionId,
        rows.map((r) => r.id),
      ),
    );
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
  return runWrite(ctx, async (scope) => {
    const { db, plan, now, user } = scope;
    const pair = await requirePair(db, plan);
    const tab = await tabOfPair(db, pair, tabId);
    if (tab.status !== "open") throw conflict("tab_closed", `${tab.name} is already settled.`);
    const preview = await buildPreview(db, pair, tab);
    if (preview.problems.length > 0) throw invalid("settle_blocked", preview.problems.map((p) => p.text).join(" "));
    if (preview.result.netA !== input.netA)
      throw conflict("settlement_changed", `${tab.name} changed since you looked. Check the amounts again.`);

    const otherPlanId = plan.id === pair.planAId ? pair.planBId : pair.planAId;
    const otherPlan = (await db.query.plans.findFirst({ where: eq(s.plans.id, otherPlanId) }))!;
    const otherRevision = await planRevision(db, otherPlan.id);
    // A settlement adds transactions to both plans, which YNAB doesn't have.
    for (const p of [plan, otherPlan]) await refuseWhileFollowing(db, p, "settling up waits");

    const [last] = await db
      .select({ attempt: max(s.settlements.attempt) })
      .from(s.settlements)
      .where(eq(s.settlements.tabId, tab.id));
    const settlement: s.Settlement = {
      id: newId(now),
      tabId: tab.id,
      attempt: (last?.attempt ?? 0) + 1,
      status: "done",
      snapshot: {
        result: preview.result,
        legs: preview.legs,
        itemIds: preview.items.map((i) => i.id),
      } satisfies SettlementSnapshot,
      createdBy: user.id,
      ...stamp(now),
    };
    const mine: RowChange[] = [];
    const theirs: RowChange[] = [];
    const legRows: { planId: string; changes: RowChange[]; leg: s.SettlementLeg }[] = [];
    let matched = 0;
    for (const leg of preview.legs) {
      if (leg.lines.length === 0) continue;
      const changes = leg.planId === plan.id ? mine : theirs;
      const payee = await payeeNamed(db, leg.planId, leg.payee, now);
      const waiting = await waitingBankTransaction(db, leg.planId, leg.accountId!, leg.amount, scope.today);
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

    const a = pair.planAId === plan.id ? plan : otherPlan;
    const b = pair.planAId === plan.id ? otherPlan : plan;
    const owes = owesText(preview.result, a, b, plan.currency);
    const note = matched > 0 ? `; matched the e-Transfer${matched === 1 ? "" : "s"} already in the bank` : "";
    return {
      value: { settlementId: settlement.id, matched },
      changes: mine,
      action: "settlement.settle",
      summary: `Settled the ${tab.name} tab: ${owes}${note}`,
      other: {
        plan: otherPlan,
        revision: otherRevision,
        changes: theirs,
        summary: `${plan.personName} settled the ${tab.name} tab: ${owes}${note}`,
      },
    };
  });
}

/** The bank's side of a matched settlement transaction, as its own transaction waiting to be approved. */
async function splitOutBank(
  db: Db,
  row: s.Transaction,
  now: number,
): Promise<{ changes: RowChange[]; standalone: s.Transaction }> {
  const link = row.connectionAccountId
    ? await db
        .select({ provider: s.connections.provider })
        .from(s.connectionAccounts)
        .innerJoin(s.connections, eq(s.connections.id, s.connectionAccounts.connectionId))
        .where(eq(s.connectionAccounts.id, row.connectionAccountId))
    : [];
  // Named from the bank's text, as an import would name it, rather than "Settle up: …" or no payee.
  const payee = await payeeNamed(
    db,
    row.planId,
    cleanName(row.payeeRaw ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200),
    now,
  );
  const standalone: s.Transaction = {
    ...row,
    id: newId(now),
    payeeId: payee.payeeId,
    memo: null,
    needsReview: true,
    source: link[0]?.provider === "file" ? "file" : "bank",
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
  return {
    standalone,
    changes: [...payee.changes, created("transactions", standalone), created("transaction_lines", line)],
  };
}

async function undoLeg(
  db: Db,
  leg: s.SettlementLeg,
  now: number,
): Promise<{ changes: RowChange[]; unmatched: boolean }> {
  const row = await db.query.transactions.findFirst({ where: eq(s.transactions.id, leg.transactionId) });
  if (!row || row.deletedAt !== null) return { changes: [], unmatched: false };
  const changes: RowChange[] = [];
  const matched = row.externalId !== null;
  if (matched) changes.push(...(await splitOutBank(db, row, now)).changes);
  changes.push(
    updated("transactions", row, {
      ...row,
      ...(matched ? { externalId: null, pendingExternalId: null, connectionAccountId: null } : {}),
      deletedAt: now,
      updatedAt: now,
    }),
  );
  return { changes, unmatched: matched };
}

/**
 * Undoes a settlement from either plan: both transactions go (an e-Transfer already matched to one is
 * kept as its own transaction to approve), and the tab reopens with its items. When a new default tab
 * was opened since, its items join the reopened one and it goes.
 */
export function undoSettlement(ctx: WriteContext, settlementId: string, options: { activityId?: string } = {}) {
  return runWrite(ctx, async ({ db, plan, now, activityId }) => {
    const pair = await requirePair(db, plan);
    const settlement = await db.query.settlements.findFirst({ where: eq(s.settlements.id, settlementId) });
    const tab = settlement
      ? await db.query.tabs.findFirst({
          where: and(eq(s.tabs.id, settlement.tabId), eq(s.tabs.sharingPairId, pair.id)),
        })
      : undefined;
    if (!settlement || !tab) throw notFound("settlement_not_found", "This settlement isn't shared with this plan.");
    if (settlement.status !== "done") throw conflict("already_undone", "This settlement has already been undone.");

    const otherPlanId = plan.id === pair.planAId ? pair.planBId : pair.planAId;
    const otherPlan = (await db.query.plans.findFirst({ where: eq(s.plans.id, otherPlanId) }))!;
    const otherRevision = await planRevision(db, otherPlan.id);
    const legs = await db.select().from(s.settlementLegs).where(eq(s.settlementLegs.settlementId, settlement.id));
    const mine: RowChange[] = [];
    const theirs: RowChange[] = [];
    let unmatched = 0;
    for (const leg of legs) {
      const undone = await undoLeg(db, leg, now);
      (leg.planId === plan.id ? mine : theirs).push(...undone.changes);
      if (undone.unmatched) unmatched++;
    }
    mine.push(updated("settlements", settlement, { ...settlement, status: "undone", updatedAt: now }));
    mine.push(updated("tabs", tab, { ...tab, status: "open", closedAt: null, closedBy: null, updatedAt: now }));
    if (tab.isDefault) {
      const newer = await db.query.tabs.findFirst({
        where: and(eq(s.tabs.sharingPairId, pair.id), eq(s.tabs.isDefault, true), eq(s.tabs.status, "open")),
      });
      if (newer) {
        const onNewer = await db.select().from(s.sharedItems).where(onTab(pair, newer.id));
        for (const item of onNewer)
          mine.push(updated("shared_items", item, { ...item, tabId: tab.id, updatedAt: now }));
        mine.push(deleted("tabs", newer));
      }
    }
    const note =
      unmatched > 0
        ? `; the e-Transfer${unmatched === 1 ? "" : "s"} it matched now wait${unmatched === 1 ? "s" : ""} to be approved`
        : "";
    const entry = options.activityId ?? (await settleEntryId(db, pair, settlement));
    return {
      value: null,
      changes: mine,
      affectsAll: true,
      action: "settlement.undo",
      summary: `Undid the settlement of the ${tab.name} tab${note}`,
      undoable: false,
      other: {
        plan: otherPlan,
        revision: otherRevision,
        changes: theirs,
        summary: `${plan.personName} undid the settlement of the ${tab.name} tab${note}`,
      },
      extra: entry ? [db.update(s.activityLog).set({ undoneBy: activityId }).where(eq(s.activityLog.id, entry))] : [],
    };
  });
}

/**
 * The activity entry that settled this settlement, so undoing it from the Settle up screen marks it undone.
 * One write made both, at the same moment, so only the entries of that moment are read.
 */
async function settleEntryId(db: Db, pair: s.SharingPair, settlement: s.Settlement): Promise<string | null> {
  const [entry] = await db
    .select({ id: s.activityLog.id })
    .from(s.activityLog)
    .where(
      and(
        inArray(s.activityLog.planId, [pair.planAId, pair.planBId]),
        eq(s.activityLog.at, settlement.createdAt),
        eq(s.activityLog.action, "settlement.settle"),
        isNull(s.activityLog.undoneBy),
        sql`${s.activityLog.undo} like ${`%${settlement.id}%`}`,
      ),
    )
    .limit(1);
  return entry?.id ?? null;
}
