/**
 * Where a write shows in the plan's registers, sent with its result so the client reads only those
 * pages again, rather than everything that was scrolled through (technical design §14).
 */
import type * as s from "../../db/schema";
import type { RowChange } from "./changes";

export interface RegisterTouch {
  /** Dates of the transactions that were added, changed or removed, before and after. */
  dates: string[];
  /** Lines whose shared item changed. */
  lineIds: string[];
}

/** Past this many dates or lines, reading everything again is simpler. */
const LIMIT = 100;

/**
 * What a change set changes in the registers, without their filters. Null when it can't be told from the
 * changed rows alone. Names of accounts and categories don't count: the client has those separately.
 */
export function registerTouch(changes: readonly RowChange[]): RegisterTouch | null {
  const dates = new Set<string>();
  const lineIds = new Set<string>();
  const transactions = new Set<string>();
  const withLines = new Set<string>();
  for (const change of changes) {
    const row = change.after ?? change.before;
    if (!row) continue;
    if (change.table === "transactions") transactions.add((row as s.Transaction).id);
    if (change.table === "transaction_lines") withLines.add((row as s.TransactionLine).transactionId);
  }
  for (const change of changes) {
    switch (change.table) {
      case "transactions": {
        const { before, after } = change;
        // A transfer's other side shows this side's account and category, and can have another date.
        const seenFromOtherSide =
          !before ||
          !after ||
          withLines.has(after.id) ||
          before.accountId !== after.accountId ||
          before.transferTransactionId !== after.transferTransactionId;
        for (const row of [before, after]) {
          if (!row) continue;
          if (seenFromOtherSide && row.transferTransactionId && !transactions.has(row.transferTransactionId))
            return null;
          dates.add(row.date);
        }
        break;
      }
      case "transaction_lines": {
        const row = change.after ?? change.before;
        if (row && !transactions.has(row.transactionId)) return null;
        break;
      }
      case "shared_items":
        for (const row of [change.before, change.after]) {
          if (!row) continue;
          lineIds.add(row.lineId);
        }
        break;
      // A renamed payee shows on all its transactions, and a tab's state on all its items.
      case "payees":
      case "tabs":
        if (change.before && change.after) return null;
        break;
      default:
        break;
    }
  }
  if (dates.size > LIMIT || lineIds.size > LIMIT) return null;
  return { dates: [...dates], lineIds: [...lineIds] };
}
