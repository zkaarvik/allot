/**
 * The names people give the bank's payees (product plan §5.4): changing the payee of a transaction with a
 * bank's text is remembered for the name in that text, so the next one from there gets the same payee.
 */
import { and, eq, isNull, ne } from "drizzle-orm";
import { bankNameKey } from "../../domain/bankNames";
import * as s from "../../db/schema";
import { among, waitsForApproval } from "../chunks";
import type { Db } from "../env";
import type { Found } from "../together";
import { created, type RowChange, updated } from "./changes";
import { stamp } from "./lookups";
import { itemsFrom, itemsOnTransactionsRead } from "./sharedItems";

/** The payees remembered for these bank texts, by `bankNameKey`. */
export async function rememberedPayees(
  db: Db,
  planId: string,
  descriptions: readonly string[],
): Promise<Map<string, string>> {
  const keys = [...new Set(descriptions.map(bankNameKey).filter((k) => k !== null))];
  if (keys.length === 0) return new Map();
  const rows = await db
    .select({ bankName: s.payeeNames.bankName, payeeId: s.payeeNames.payeeId })
    .from(s.payeeNames)
    .where(and(eq(s.payeeNames.planId, planId), among(s.payeeNames.bankName, keys)));
  return new Map(rows.map((r) => [r.bankName, r.payeeId]));
}

/** The name in a transaction's text from the bank that its payee is remembered for. Null when there's none. */
const nameFromBank = (t: s.Transaction) => (t.payeeRaw && !t.transferTransactionId ? bankNameKey(t.payeeRaw) : null);

/**
 * Finds what `rememberPayee` needs: the payee remembered so far, and the others waiting to be approved that have
 * the payee this one has. Nothing unless its payee is `changed`. Not run yet, so it can be read together with
 * other things.
 */
export function rememberPayeeReads(db: Db, before: s.Transaction, changed: boolean) {
  const bankName = changed ? nameFromBank(before) : null;
  if (!bankName) return { remembered: null, waiting: null };
  const { planId } = before;
  return {
    remembered: db
      .select()
      .from(s.payeeNames)
      .where(and(eq(s.payeeNames.planId, planId), eq(s.payeeNames.bankName, bankName))),
    waiting: db
      .select()
      .from(s.transactions)
      .where(
        and(
          eq(s.transactions.planId, planId),
          waitsForApproval,
          isNull(s.transactions.deletedAt),
          isNull(s.transactions.transferTransactionId),
          before.payeeId ? eq(s.transactions.payeeId, before.payeeId) : isNull(s.transactions.payeeId),
          ne(s.transactions.id, before.id),
        ),
      ),
  };
}

/**
 * Row changes that remember the payee a transaction was changed to, and give it to the others waiting to be
 * approved that have the same name from the bank and the payee this one had. The last change wins, so
 * changing it back corrects it. Nothing is remembered without a bank's text, or for one that names nobody.
 * `found` is what `rememberPayeeReads` found.
 */
export async function rememberPayee(
  db: Db,
  before: s.Transaction,
  payee: { id: string | null; name: string },
  found: Found<ReturnType<typeof rememberPayeeReads>>,
  now: number,
): Promise<{ changes: RowChange[]; others: number }> {
  const bankName = nameFromBank(before);
  if (!bankName || !payee.id || payee.id === before.payeeId) return { changes: [], others: 0 };
  const { planId } = before;
  const [remembered] = found.remembered;
  const changes: RowChange[] = [];
  if (!remembered) changes.push(created("payee_names", { planId, bankName, payeeId: payee.id, ...stamp(now) }));
  else if (remembered.payeeId !== payee.id)
    changes.push(updated("payee_names", remembered, { ...remembered, payeeId: payee.id, updatedAt: now }));

  const others = found.waiting.filter((t) => t.payeeRaw && bankNameKey(t.payeeRaw) === bankName);
  for (const t of others) changes.push(updated("transactions", t, { ...t, payeeId: payee.id, updatedAt: now }));
  if (others.length > 0) {
    // What the other plan sees of a shared one is its payee's name.
    const items = await itemsOnTransactionsRead(
      db,
      among(
        s.transactionLines.transactionId,
        others.map((t) => t.id),
      ),
    );
    for (const { state, ...item } of itemsFrom(items)) {
      if (state !== "settled" && item.description !== payee.name)
        changes.push(updated("shared_items", item, { ...item, description: payee.name, updatedAt: now }));
    }
  }
  return { changes, others: others.length };
}
