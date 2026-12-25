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
 * Where a shared category's line goes in a plan: its settlement mapping, else the one category whose
 * import mapping points at it. Null when neither says.
 */
export async function settlementTargets(db: Db, planId: string, sharedCategoryIds: string[]) {
  const mappings = await db
    .select(mappingColumns)
    .from(s.sharedCategoryMappings)
    .innerJoin(s.categories, eq(s.categories.id, s.sharedCategoryMappings.categoryId))
    .where(
      and(
        eq(s.sharedCategoryMappings.planId, planId),
        inArray(s.sharedCategoryMappings.sharedCategoryId, sharedCategoryIds),
        isNull(s.categories.deletedAt),
      ),
    );
  return targetsFrom(mappings, sharedCategoryIds);
}

function targetsFrom(mappings: readonly Mapping[], sharedCategoryIds: readonly string[]) {
  const targets = new Map<string, { categoryId: string; name: string }>();
  for (const id of sharedCategoryIds) {
    const settlement = mappings.find((m) => m.kind === "settlement" && m.sharedCategoryId === id);
    const imports = mappings.filter((m) => m.kind === "import" && m.sharedCategoryId === id);
    const target = settlement ?? (imports.length === 1 ? imports[0] : undefined);
    if (target) targets.set(id, { categoryId: target.categoryId, name: target.name });
  }
  return targets;
}

/** Marks an item with no shared category yet, counted in the payer's own category. */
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
export const planMappings = (db: Db, planId: string) =>
  db
    .select(mappingColumns)
    .from(s.sharedCategoryMappings)
    .innerJoin(s.categories, eq(s.categories.id, s.sharedCategoryMappings.categoryId))
    .where(and(eq(s.sharedCategoryMappings.planId, planId), isNull(s.categories.deletedAt)));

/**
 * What settling everything unsettled would bring to each of the plan's categories (positive), or take from it
 * (negative): items on an open tab, and items still to share, which count with the default tab. Each tab is
 * worked out by itself, as settling does, so the cents match the Settle up screen. Categories that come out even
 * are left out. `unplaced` has the shared categories no category in the plan is chosen for.
 */
export function owedByCategory(
  planId: string,
  rows: Awaited<ReturnType<typeof unsettledItems>>,
  mappings: readonly Mapping[],
) {
  const tabs = new Map<string, { side: Side; items: SettlementItem[] }>();
  for (const row of rows) {
    const own = row.payerPlanId === planId && row.ownCategoryId ? OWN + row.ownCategoryId : null;
    const categoryId = row.sharedCategoryId ?? own;
    if (!categoryId) continue;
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
  const sharedIds = [...new Set(lines.map((l) => l.categoryId).filter((id) => !id.startsWith(OWN)))];
  const targets = targetsFrom(mappings, sharedIds);
  const names = new Map(rows.map((r) => [r.sharedCategoryId, r.sharedCategoryName]));
  const owed = new Map<string, Cents>();
  const unplaced = new Map<string, Cents>();
  for (const line of lines) {
    const target = line.categoryId.startsWith(OWN)
      ? line.categoryId.slice(OWN.length)
      : targets.get(line.categoryId)?.categoryId;
    const [sums, id] = target ? [owed, target] : [unplaced, line.categoryId];
    sums.set(id, cents((sums.get(id) ?? 0) + line.amount));
  }
  return {
    owed: new Map([...owed].filter(([, amount]) => amount !== 0)),
    unplaced: [...unplaced]
      .filter(([, amount]) => amount !== 0)
      .map(([id, amount]) => ({ sharedCategoryId: id, name: names.get(id) ?? "", amount })),
  };
}
