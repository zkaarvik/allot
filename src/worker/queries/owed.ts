/**
 * Where settling puts money in a plan, and what each category is owed, or owes, for shared spending that
 * isn't settled yet (product plan §5.1, "Owed to you").
 */
import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { cents, type Cents } from "../../domain/money";
import { computeSettlement, legLines, type SettlementItem, type Side } from "../../domain/settlement";
import * as s from "../../db/schema";
import type { Db } from "../env";

const mappingColumns = {
  kind: s.sharedCategoryMappings.kind,
  categoryId: s.sharedCategoryMappings.categoryId,
  sharedCategoryId: s.sharedCategoryMappings.sharedCategoryId,
  name: s.categories.name,
};
type Mapping = { kind: "import" | "settlement"; categoryId: string; sharedCategoryId: string; name: string };

/**
 * Where each shared category's line goes in a plan, from the plan's mappings: its settlement mapping, else the
 * one category whose import mapping points at it. Left out when neither says.
 */
export function targetsFrom(mappings: readonly Mapping[], sharedCategoryIds: readonly string[]) {
  const targets = new Map<string, { categoryId: string; name: string }>();
  for (const id of sharedCategoryIds) {
    const settlement = mappings.find((m) => m.kind === "settlement" && m.sharedCategoryId === id);
    const imports = mappings.filter((m) => m.kind === "import" && m.sharedCategoryId === id);
    const target = settlement ?? (imports.length === 1 ? imports[0] : undefined);
    if (target) targets.set(id, { categoryId: target.categoryId, name: target.name });
  }
  return targets;
}

/** Marks an item with no shared category yet, followed by its category in the payer's plan, if it has one. */
const OWN = "own:";

/**
 * That a shared item isn't settled, in these pairs (a condition on `p`). The items to share and those on open tabs
 * are looked up apart, pair and tab first: asked for with `OR`, SQLite reads every item the pair ever shared. The
 * cross joins keep that order.
 */
export const unsettledIn = (pairs: SQL): SQL => sql`${s.sharedItems.id} in (
  select i.id from sharing_pairs p cross join shared_items i on i.sharing_pair_id = p.id and i.tab_id is null
  where ${pairs}
  union all
  select i.id from sharing_pairs p cross join tabs o on o.sharing_pair_id = p.id and o.status = 'open'
    cross join shared_items i on i.sharing_pair_id = p.id and i.tab_id = o.id
  where ${pairs})`;

/** The plan's shared items that aren't settled, for `owedByCategory`. Not run yet, so it can go in a batch. */
export const unsettledItems = (db: Db, planId: string) =>
  db
    .select({
      pairId: s.sharingPairs.id,
      planAId: s.sharingPairs.planAId,
      payerPlanId: s.sharedItems.payerPlanId,
      sharedAmount: s.sharedItems.sharedAmount,
      payerShareBps: s.sharedItems.payerShareBps,
      sharedCategoryId: s.sharedItems.sharedCategoryId,
      sharedCategoryName: s.sharedCategories.name,
      tabId: s.sharedItems.tabId,
      isDefault: s.tabs.isDefault,
      ownCategoryId: s.transactionLines.categoryId,
    })
    .from(s.sharingPairs)
    .innerJoin(s.sharedItems, eq(s.sharedItems.sharingPairId, s.sharingPairs.id))
    .leftJoin(s.tabs, eq(s.tabs.id, s.sharedItems.tabId))
    .leftJoin(s.transactionLines, eq(s.transactionLines.id, s.sharedItems.lineId))
    .leftJoin(s.sharedCategories, eq(s.sharedCategories.id, s.sharedItems.sharedCategoryId))
    .where(unsettledIn(sql`(p.plan_a_id = ${planId} or p.plan_b_id = ${planId})`));

/** Where each shared category goes in the plan, for `owedByCategory`. Not run yet, so it can go in a batch. */
export const planMappings = (db: Db, planId: string) => mappingsOf(db, [planId]);

/** Where each shared category goes in each of these plans, for `targetsFrom`. Not run yet, so it can go in a batch. */
export const mappingsOf = (db: Db, planIds: SQL | string[]) =>
  db
    .select({ ...mappingColumns, planId: s.sharedCategoryMappings.planId })
    .from(s.sharedCategoryMappings)
    .innerJoin(s.categories, eq(s.categories.id, s.sharedCategoryMappings.categoryId))
    .where(and(inArray(s.sharedCategoryMappings.planId, planIds), isNull(s.categories.deletedAt)));

/**
 * What settling everything unsettled would bring to each of the plan's categories (positive), or take from it
 * (negative): items on an open tab, and items still to share, which count with the default tab. Each tab is
 * worked out by itself, as settling does, so the cents match the Settle up screen. Categories that come out even
 * are left out. `unplaced` has the shared categories no category in the plan is chosen for.
 *
 * An item with no shared category yet counts in the payer's own category. In the other plan, or when the payer's
 * category isn't `listed` in the plan (it's income, or not chosen yet), it's in `unplaced` with no shared category. Both plans add up the same lines,
 * so what one is owed is exactly what the other owes.
 */
export function owedByCategory(
  planId: string,
  rows: Awaited<ReturnType<typeof unsettledItems>>,
  mappings: readonly Mapping[],
  listed: ReadonlySet<string>,
) {
  const tabs = new Map<string, { side: Side; items: SettlementItem[] }>();
  /** Where each line with no shared category goes: a category in this plan, or nowhere yet. */
  const ownTargets = new Map<string, string | null>();
  for (const row of rows) {
    const categoryId = row.sharedCategoryId ?? OWN + (row.ownCategoryId ?? "");
    if (row.sharedCategoryId === null) {
      const mine = row.payerPlanId === planId && row.ownCategoryId !== null && listed.has(row.ownCategoryId);
      ownTargets.set(categoryId, mine ? row.ownCategoryId : null);
    }
    const key = `${row.pairId}:${row.tabId === null || row.isDefault ? "default" : row.tabId}`;
    const tab = tabs.get(key) ?? { side: planId === row.planAId ? "A" : "B", items: [] };
    tab.items.push({
      payer: row.payerPlanId === row.planAId ? "A" : "B",
      categoryId,
      sharedAmount: cents(row.sharedAmount),
      payerShareBps: row.payerShareBps,
    });
    tabs.set(key, tab);
  }

  const lines = [...tabs.values()].flatMap((tab) => legLines(computeSettlement(tab.items), tab.side));
  const sharedIds = [...new Set(lines.map((l) => l.categoryId).filter((id) => !ownTargets.has(id)))];
  const targets = targetsFrom(mappings, sharedIds);
  const names = new Map(rows.map((r) => [r.sharedCategoryId, r.sharedCategoryName]));
  const owed = new Map<string, Cents>();
  const unplaced = new Map<string | null, Cents>();
  const add = <K>(sums: Map<K, Cents>, key: K, amount: Cents) => sums.set(key, cents((sums.get(key) ?? 0) + amount));
  for (const { categoryId, amount } of lines) {
    const own = ownTargets.has(categoryId);
    const target = own ? ownTargets.get(categoryId) : targets.get(categoryId)?.categoryId;
    if (target) add(owed, target, amount);
    else add(unplaced, own ? null : categoryId, amount);
  }
  return {
    owed: new Map([...owed].filter(([, amount]) => amount !== 0)),
    unplaced: [...unplaced]
      .filter(([, amount]) => amount !== 0)
      .map(([id, amount]) => ({ sharedCategoryId: id, name: names.get(id) ?? "", amount })),
  };
}
