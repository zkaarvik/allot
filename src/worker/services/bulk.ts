/**
 * Changing many transactions at once from the register (product plan §5.3): recategorize, mark cleared,
 * mark shared, delete. Each is one write with one Undo. What a change can't apply to, such as a category
 * on a transfer, is passed over and counted, so a mixed selection still works. One that would change the category of
 * something in a closed account, or delete it, is refused as a whole, as it is for one transaction.
 */
import { and, eq, isNull } from "drizzle-orm";
import { needsCategory } from "../../domain/approvals";
import * as s from "../../db/schema";
import { plural } from "../../domain/words";
import { among, checked } from "../chunks";
import type { Db } from "../env";
import { together } from "../together";
import { type RowChange, updated } from "./changes";
import { invalid, notFound } from "./errors";
import { categoryInPlan } from "./lookups";
import {
  categoriesOf,
  itemsFrom,
  itemsOnLines,
  itemsOnTransactionsRead,
  matchesFrom,
  matchesRead,
  refuseSettlementChange,
  shareChanges,
  sharedCategoryChanges,
  sharedChangesForDelete,
  unshareChanges,
} from "./sharedItems";
import { refuseClosed } from "./transactions";
import { runWrite, type WriteContext, type WriteScope } from "./write";

/** The most transactions one bulk edit changes, so its batch and its Undo stay a reasonable size. */
export const BULK_LIMIT = 500;

export type BulkChange =
  | { kind: "categorise"; categoryId: string }
  /**
   * What the screen showed, for the ones changed elsewhere meanwhile. `shownCleared` showed as only cleared: "not
   * cleared" leaves those reconciled since. `shownUncleared` showed as not cleared: "cleared" has those that already
   * are read again.
   */
  | {
      kind: "cleared";
      cleared: boolean;
      shownCleared?: string[] | undefined;
      shownUncleared?: string[] | undefined;
    }
  | { kind: "share"; shared: boolean }
  | { kind: "delete" };

async function transactionsById(db: Db, planId: string, ids: readonly string[]): Promise<s.Transaction[]> {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(s.transactions)
    .where(
      and(among(s.transactions.id, ids), checked(s.transactions.planId, planId), isNull(s.transactions.deletedAt)),
    );
}

const counted = (n: number) => plural(n, "transaction", "transactions");

export function bulkEdit(ctx: WriteContext, input: { transactionIds: string[]; change: BulkChange }) {
  const reads = { planAccounts: ctx.db.select().from(s.accounts).where(eq(s.accounts.planId, ctx.planId)) };
  const build = async ({ db, plan, now, found }: WriteScope<typeof reads>) => {
    const { change } = input;
    const accounts = new Map(found.planAccounts.map((a) => [a.id, a]));
    const accountsOf = (transactions: s.Transaction[]) => transactions.flatMap((t) => accounts.get(t.accountId) ?? []);
    const ids = [...new Set(input.transactionIds)];
    const rows = await transactionsById(db, plan.id, ids);
    if (rows.length !== ids.length)
      throw notFound(
        "transaction_not_found",
        "Some of these transactions aren't in the plan any more. Select them again.",
      );

    /** Each row changed, the ones passed over, and the summary's words for what happened. */
    const result = (changes: RowChange[], changed: number, what: string, action: string) => {
      if (changes.length === 0)
        throw invalid(
          "nothing_to_change",
          ids.length === 1
            ? "This change doesn't apply to the selected transaction."
            : "This change doesn't apply to any of the selected transactions.",
        );
      const left = rows.length - changed;
      return {
        value: { changed, left },
        changes,
        action,
        summary: `${what}${changed > 0 && left > 0 ? ` (${left} left as ${left === 1 ? "it was" : "they were"})` : ""}`,
      };
    };

    if (change.kind === "cleared") {
      // A reconciled one is already cleared.
      const different = rows.filter((t) => (t.cleared !== "uncleared") !== change.cleared);
      const shownCleared = new Set(change.cleared ? [] : change.shownCleared);
      const reconciledSince = different.filter((t) => t.cleared === "reconciled" && shownCleared.has(t.id));
      const open = different.filter((t) => !reconciledSince.includes(t));
      const shownUncleared = new Set(change.cleared ? change.shownUncleared : []);
      const clearedSince = rows.filter((t) => t.cleared !== "uncleared" && shownUncleared.has(t.id));
      // Whoever asked saw the ones cleared since change too, so they count.
      const marked = open.length + clearedSince.length;
      const changes = [
        ...open.map((t) =>
          updated("transactions", t, { ...t, cleared: change.cleared ? "cleared" : "uncleared", updatedAt: now }),
        ),
        // Listed as they are, so the register that showed them otherwise reads them again, as in `setCleared`.
        ...[...reconciledSince, ...clearedSince].map((t) => updated("transactions", t, t)),
      ];
      return result(
        changes,
        marked,
        marked === 0
          ? `Left ${counted(reconciledSince.length)} as reconciled`
          : `Marked ${counted(marked)} as ${change.cleared ? "cleared" : "not cleared"}`,
        "transaction.bulk_cleared",
      );
    }

    const selected = new Set(ids);
    const others = await transactionsById(
      db,
      plan.id,
      rows.flatMap((t) =>
        t.transferTransactionId && !selected.has(t.transferTransactionId) ? [t.transferTransactionId] : [],
      ),
    );

    if (change.kind === "delete") {
      const all = [...rows, ...others];
      refuseClosed(accountsOf(all));
      await refuseSettlementChange(db, all, "it can't be deleted");
      const onLines = among(
        s.transactionLines.transactionId,
        all.map((t) => t.id),
      );
      const shared = sharedChangesForDelete(itemsFrom(await itemsOnTransactionsRead(db, onLines)));
      return result(
        [...shared, ...all.map((t) => updated("transactions", t, { ...t, deletedAt: now, updatedAt: now }))],
        rows.length,
        `Deleted ${counted(rows.length)}`,
        "transaction.bulk_delete",
      );
    }

    const lines = new Map<string, s.TransactionLine[]>();
    for (const line of await db.select().from(s.transactionLines).where(among(s.transactionLines.transactionId, ids))) {
      lines.set(line.transactionId, [...(lines.get(line.transactionId) ?? []), line]);
    }

    if (change.kind === "categorise") {
      const category = await categoryInPlan(db, plan.id, change.categoryId);
      const byId = new Map([...rows, ...others].map((t) => [t.id, t]));
      const fitting = rows.flatMap((t) => {
        const own = lines.get(t.id) ?? [];
        const other = t.transferTransactionId ? byId.get(t.transferTransactionId) : undefined;
        // Whether it takes a category at all: the same rule as whether an empty one is needed.
        const takes = needsCategory({
          onBudget: accounts.get(t.accountId)?.onBudget ?? true,
          otherOnBudget: other ? (accounts.get(other.accountId)?.onBudget ?? true) : null,
          lines: [{ categoryId: null }],
        });
        // A split's lines each have their own category, so one for them all would lose that.
        return takes && own.length === 1 && own[0]!.categoryId !== category.id
          ? [{ t, other, before: own[0]!, after: { ...own[0]!, categoryId: category.id, updatedAt: now } }]
          : [];
      });
      // A transfer is one change, so its other side's account counts too.
      refuseClosed(accountsOf(fitting.flatMap(({ t, other }) => (other ? [t, other] : [t]))));
      const onLines = among(
        s.transactionLines.id,
        fitting.map((f) => f.before.id),
      );
      const { shared, matches } = await together(db, {
        shared: itemsOnTransactionsRead(db, onLines),
        matches: matchesRead(db, plan.id),
      });
      const changes = [
        ...fitting.flatMap(({ t, before, after }) => [
          updated("transactions", t, { ...t, updatedAt: now }),
          updated("transaction_lines", before, after),
        ]),
        ...sharedCategoryChanges(itemsFrom(shared), fitting, matchesFrom(matches), now),
      ];
      return result(
        changes,
        fitting.length,
        `Moved ${counted(fitting.length)} to ${category.name}`,
        "transaction.bulk_categorise",
      );
    }

    const own = rows.flatMap((t) => lines.get(t.id) ?? []);
    const ownerOf = new Map(own.map((l) => [l.id, l.transactionId]));
    const items = await itemsOnLines(
      db,
      own.map((l) => l.id),
    );
    if (change.shared) {
      const taken = new Set(items.map((i) => i.lineId));
      const shareable = rows
        .filter((t) => !t.transferTransactionId && accounts.get(t.accountId)?.onBudget)
        .flatMap((t) => (lines.get(t.id) ?? []).filter((l) => l.amount !== 0 && !taken.has(l.id)));
      const { changes, lineCategories } = await shareChanges(db, plan, now, { lineIds: shareable.map((l) => l.id) });
      const count = new Set(shareable.map((l) => l.transactionId)).size;
      return {
        ...result(changes, count, `Marked ${counted(count)} as shared`, "transaction.bulk_share"),
        lineCategories,
      };
    }
    // Only what isn't on a tab yet: the rest is taken off on the Settle up screen.
    const open = items.filter((i) => i.state === "to_share" && i.payerPlanId === plan.id);
    const count = new Set(open.map((i) => ownerOf.get(i.lineId))).size;
    const shared = new Set(open.map((i) => i.lineId));
    return {
      ...result(unshareChanges(open), count, `Marked ${counted(count)} as not shared`, "transaction.bulk_share"),
      lineCategories: categoriesOf(own.filter((l) => shared.has(l.id))),
    };
  };
  return runWrite(ctx, build, reads);
}
