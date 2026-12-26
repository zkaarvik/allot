/**
 * Payee rules (product plan §5.4): reading a plan's rules, adding, changing and removing them, using a
 * new rule on the transactions waiting to be approved, and making rules from a plan's history.
 */
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { HISTORY_DAYS, suggestedCategories } from "../../domain/approvals";
import { addDays } from "../../domain/dates";
import { normalise, type RuleMatch, ruleFor } from "../../domain/payeeRules";
import { validateShareBps } from "../../domain/settlement";
import * as s from "../../db/schema";
import { plural } from "../../domain/words";
import { waitsForApproval } from "../chunks";
import type { Db } from "../env";
import { created, deleted, type RowChange, updated } from "./changes";
import { conflict, invalid, notFound } from "./errors";
import { categoryInPlan, payeeNamed, stamp } from "./lookups";
import { itemsOnLines, pairOfPlan, ruleShareContext, ruleSharedItem } from "./sharedItems";
import { newId, runWrite, type WriteContext } from "./write";

export type UsableRule = Pick<
  s.PayeeRule,
  "id" | "match" | "pattern" | "payeeId" | "categoryId" | "shared" | "shareBps"
>;

/** A plan's rules as matching uses them. A rule's category that was deleted since counts as none. Not run until awaited, so it can go in a batch. */
export const planRules = (db: Db, planId: string) =>
  db
    .select({
      id: s.payeeRules.id,
      match: s.payeeRules.match,
      pattern: s.payeeRules.pattern,
      payeeId: s.payeeRules.payeeId,
      categoryId: sql<string | null>`case when ${s.categories.deletedAt} is null then ${s.payeeRules.categoryId} end`,
      shared: s.payeeRules.shared,
      shareBps: s.payeeRules.shareBps,
    })
    .from(s.payeeRules)
    .leftJoin(s.categories, eq(s.categories.id, s.payeeRules.categoryId))
    .where(eq(s.payeeRules.planId, planId));

/** Every rule with the names a screen shows, most specific first within each kind of match. */
export async function ruleList(db: Db, planId: string) {
  const rows = await db
    .select({
      id: s.payeeRules.id,
      match: s.payeeRules.match,
      pattern: s.payeeRules.pattern,
      payeeId: s.payeeRules.payeeId,
      payee: s.payees.name,
      categoryId: s.payeeRules.categoryId,
      shared: s.payeeRules.shared,
      shareBps: s.payeeRules.shareBps,
      createdAt: s.payeeRules.createdAt,
    })
    .from(s.payeeRules)
    .leftJoin(s.payees, eq(s.payees.id, s.payeeRules.payeeId))
    .where(eq(s.payeeRules.planId, planId));
  return rows.sort((a, b) => a.pattern.localeCompare(b.pattern) || a.match.localeCompare(b.match));
}

export interface RuleInput {
  match: RuleMatch;
  pattern: string;
  /** The payee to use instead of the bank's name; empty keeps the cleaned name. */
  payee?: string | null;
  categoryId?: string | null;
  /** Marks what the rule matches as shared (To share). */
  shared?: boolean | undefined;
  /** The payer's share for a shared match; null or left out uses the usual split. */
  shareBps?: number | null | undefined;
}

const MATCH_WORDS: Record<RuleMatch, string> = { exact: "is", starts_with: "starts with", contains: "contains" };

async function checkInput(db: Db, planId: string, input: RuleInput) {
  const pattern = normalise(input.pattern);
  if (!pattern) throw invalid("pattern_required", "Type the bank text the rule looks for.");
  if (pattern.length > 100) throw invalid("pattern_too_long", "Keep the bank text to 100 characters or fewer.");
  const payeeName = input.payee?.trim() || null;
  const categoryId = input.categoryId ?? null;
  const shared = input.shared ?? false;
  const shareBps = shared ? (input.shareBps ?? null) : null;
  if (!payeeName && !categoryId && !shared)
    throw invalid("rule_empty", "Choose a payee name, a category, shared, or more than one.");
  if (categoryId) await categoryInPlan(db, planId, categoryId);
  if (shared && !(await pairOfPlan(db, planId)))
    throw invalid("not_sharing", "This plan doesn't share expenses with another plan yet. Set it up in Settings.");
  if (shareBps !== null && !validateShareBps(shareBps))
    throw invalid("share_invalid", "A share is between 0% and 100%.");
  return { pattern, payeeName, categoryId, shared, shareBps };
}

async function refuseDuplicate(db: Db, planId: string, match: RuleMatch, pattern: string, except?: string) {
  const same = await db.query.payeeRules.findFirst({
    where: and(eq(s.payeeRules.planId, planId), eq(s.payeeRules.match, match), eq(s.payeeRules.pattern, pattern)),
  });
  if (same && same.id !== except)
    throw conflict("rule_exists", `There's already a rule for bank text that ${MATCH_WORDS[match]} "${pattern}".`);
}

/**
 * Row changes that use the plan's rules on the transactions waiting to be approved that `rule` now
 * applies to: their payee, and the category of a single line that still needs one.
 */
async function useOnWaiting(
  db: Db,
  planId: string,
  rules: UsableRule[],
  rule: UsableRule,
  now: number,
): Promise<{ changes: RowChange[]; count: number }> {
  const waiting = await db
    .select({ t: s.transactions, payee: s.payees.name, onBudget: s.accounts.onBudget })
    .from(s.transactions)
    .innerJoin(s.accounts, eq(s.accounts.id, s.transactions.accountId))
    .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
    .where(and(eq(s.transactions.planId, planId), waitsForApproval, isNull(s.transactions.deletedAt)));
  const changes: RowChange[] = [];
  const sharing = rule.shared ? await ruleShareContext(db, planId) : null;
  let count = 0;
  for (const { t, payee, onBudget } of waiting) {
    if (ruleFor(rules, { description: t.payeeRaw, name: payee })?.id !== rule.id) continue;
    let changed = false;
    if (rule.payeeId && t.payeeId !== rule.payeeId) {
      changes.push(updated("transactions", t, { ...t, payeeId: rule.payeeId, updatedAt: now }));
      changed = true;
    }
    if ((rule.categoryId || sharing) && onBudget && !t.transferTransactionId) {
      const lines = await db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, t.id));
      const only = lines.length === 1 ? lines[0]! : null;
      let line = only;
      if (only && rule.categoryId && only.categoryId === null) {
        line = { ...only, categoryId: rule.categoryId, updatedAt: now };
        changes.push(updated("transaction_lines", only, line));
        changed = true;
      }
      // A shared rule ticks the line, unless it's already shared.
      if (line && sharing && line.amount !== 0 && (await itemsOnLines(db, [line.id])).length === 0) {
        changes.push(created("shared_items", ruleSharedItem(sharing, rule, line, t, payee ?? t.payeeRaw ?? "", now)));
        changed = true;
      }
    }
    if (changed) count++;
  }
  return { changes, count };
}

function describeRule(match: RuleMatch, pattern: string) {
  return `bank text that ${MATCH_WORDS[match]} "${pattern}"`;
}

const usedOn = (count: number) =>
  count === 0 ? "" : `, and used it on ${plural(count, "transaction", "transactions")} to approve`;

/** Adds a rule and uses it on the transactions waiting to be approved that it applies to. */
export function createRule(ctx: WriteContext, input: RuleInput) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const { pattern, payeeName, categoryId, shared, shareBps } = await checkInput(db, plan.id, input);
    await refuseDuplicate(db, plan.id, input.match, pattern);
    const payee = await payeeNamed(db, plan.id, payeeName, now);
    const rule: s.PayeeRule = {
      id: newId(now),
      planId: plan.id,
      match: input.match,
      pattern,
      payeeId: payee.payeeId,
      categoryId,
      shared,
      shareBps,
      ...stamp(now),
    };
    const rules = [...(await planRules(db, plan.id)), rule];
    const used = await useOnWaiting(db, plan.id, rules, rule, now);
    return {
      value: { rule, usedOn: used.count },
      changes: [...payee.changes, created("payee_rules", rule), ...used.changes],
      action: "rule.create",
      summary: `Added a rule for ${describeRule(input.match, pattern)}${usedOn(used.count)}`,
    };
  });
}

/** Changes a rule, and uses it on the transactions waiting to be approved that it now applies to. */
export function updateRule(ctx: WriteContext, ruleId: string, input: RuleInput) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    const before = await db.query.payeeRules.findFirst({
      where: and(eq(s.payeeRules.id, ruleId), eq(s.payeeRules.planId, plan.id)),
    });
    if (!before) throw notFound("rule_not_found", "This rule isn't in the plan.");
    const { pattern, payeeName, categoryId, shared, shareBps } = await checkInput(db, plan.id, input);
    await refuseDuplicate(db, plan.id, input.match, pattern, ruleId);
    const payee = await payeeNamed(db, plan.id, payeeName, now);
    const after: s.PayeeRule = {
      ...before,
      match: input.match,
      pattern,
      payeeId: payee.payeeId,
      categoryId,
      shared,
      shareBps,
      updatedAt: now,
    };
    const rules = (await planRules(db, plan.id)).map((r) => (r.id === ruleId ? after : r));
    const used = await useOnWaiting(db, plan.id, rules, after, now);
    return {
      value: { rule: after, usedOn: used.count },
      changes: [...payee.changes, updated("payee_rules", before, after), ...used.changes],
      action: "rule.update",
      summary: `Changed the rule for ${describeRule(after.match, pattern)}${usedOn(used.count)}`,
    };
  });
}

/** Removes a rule. Transactions it already named or categorized keep that. */
export function deleteRule(ctx: WriteContext, ruleId: string) {
  return runWrite(ctx, async ({ db, plan }) => {
    const before = await db.query.payeeRules.findFirst({
      where: and(eq(s.payeeRules.id, ruleId), eq(s.payeeRules.planId, plan.id)),
    });
    if (!before) throw notFound("rule_not_found", "This rule isn't in the plan.");
    return {
      value: null,
      changes: [deleted("payee_rules", before)],
      action: "rule.delete",
      summary: `Removed the rule for ${describeRule(before.match, before.pattern)}`,
    };
  });
}

/** Payees that aren't real payees, so they get no rule. */
const NOT_PAYEES =
  /^(transfer\b|starting balance|reconciliation balance adjustment|manual balance adjustment|balance adjustment$)/i;
/** The most rules one call makes, so its batch stays small. */
export const FROM_HISTORY_LIMIT = 1000;
/** A payee needs this many approved transactions before its usual category becomes a rule. */
const FROM_HISTORY_USES = 2;

/**
 * Makes a rule for each payee's most used category over two years of history (product plan §5.4):
 * exact matches on the payee's name, so the bank's name for it gets the category when the cleaned
 * name is the same. Payees with a rule already, or used fewer than twice, are left out.
 */
export function rulesFromHistory(ctx: WriteContext) {
  return runWrite(ctx, async ({ db, plan, now, today }) => {
    const since = addDays(today, -HISTORY_DAYS);
    const history = await db
      .select({
        payeeId: sql<string>`${s.transactions.payeeId}`,
        categoryId: sql<string>`${s.transactionLines.categoryId}`,
        uses: sql<number>`count(*)`,
        lastDate: sql<string>`max(${s.transactions.date})`,
      })
      .from(s.transactions)
      .innerJoin(s.transactionLines, eq(s.transactionLines.transactionId, s.transactions.id))
      .innerJoin(s.categories, eq(s.categories.id, s.transactionLines.categoryId))
      .where(
        and(
          eq(s.transactions.planId, plan.id),
          gte(s.transactions.date, since),
          eq(s.transactions.needsReview, false),
          isNull(s.transactions.deletedAt),
          isNull(s.transactions.transferTransactionId),
          sql`${s.transactions.payeeId} is not null`,
          isNull(s.categories.deletedAt),
          eq(s.categories.hidden, false),
          sql`(select count(*) from transaction_lines l where l.transaction_id = ${s.transactions.id}) = 1`,
        ),
      )
      .groupBy(s.transactions.payeeId, s.transactionLines.categoryId);
    const uses = new Map<string, number>();
    for (const h of history) uses.set(h.payeeId, (uses.get(h.payeeId) ?? 0) + h.uses);
    const best = suggestedCategories(history);

    const payees = new Map(
      (
        await db.select({ id: s.payees.id, name: s.payees.name }).from(s.payees).where(eq(s.payees.planId, plan.id))
      ).map((p) => [p.id, p.name]),
    );
    const existing = await planRules(db, plan.id);
    const taken = new Set(existing.map((r) => `${r.match}|${r.pattern}`));

    const rules: s.PayeeRule[] = [];
    for (const [payeeId, categoryId] of best) {
      const name = payees.get(payeeId);
      if (!name || NOT_PAYEES.test(name) || (uses.get(payeeId) ?? 0) < FROM_HISTORY_USES) continue;
      const pattern = normalise(name);
      if (!pattern || pattern.length > 100 || taken.has(`exact|${pattern}`)) continue;
      // A rule already covering this payee's name keeps it.
      if (ruleFor(existing, { name })) continue;
      taken.add(`exact|${pattern}`);
      rules.push({
        id: newId(now),
        planId: plan.id,
        match: "exact",
        pattern,
        payeeId: null,
        categoryId,
        shared: false,
        shareBps: null,
        ...stamp(now),
      });
      if (rules.length >= FROM_HISTORY_LIMIT) break;
    }
    if (rules.length === 0)
      throw conflict(
        "no_new_rules",
        "Every payee used more than once already has a rule, so there are no new rules to make.",
      );
    return {
      value: { made: rules.length, more: rules.length >= FROM_HISTORY_LIMIT },
      changes: rules.map((r) => created("payee_rules", r)),
      action: "rule.from_history",
      summary: `Made ${plural(rules.length, "rule", "rules")} from the plan's history`,
    };
  });
}
