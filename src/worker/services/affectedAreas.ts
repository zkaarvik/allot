/**
 * Which parts of a plan a write affects, sent with its result so the client reads only those again
 * (technical design §14). One left out would keep showing old figures, so when in doubt it's in.
 */
import type { PlanArea } from "../../domain/planAreas";
import type * as s from "../../db/schema";
import type { RowChange, TableName } from "./changes";

/** The areas whose reads use each table, or the totals worked out from it. A read that starts using another table goes here too. */
const readFrom: Record<TableName, readonly PlanArea[]> = {
  accounts: ["accounts", "month", "register", "approvals", "reconcile", "reports", "scheduled", "settle"],
  account_sources: ["connections", "reconcile"],
  category_groups: ["categories", "month", "reports"],
  // A deleted or hidden category is no longer suggested, and searches look at names.
  categories: ["categories", "month", "register", "approvals", "payee-category", "reports", "settle"],
  payees: ["payees", "register", "approvals", "reports", "scheduled"],
  // Read only when a bank syncs or a file is imported, for the payees of what comes in.
  payee_names: [],
  transactions: [
    "accounts",
    "month",
    "register",
    "approvals",
    "reconcile",
    "payees",
    "payee-category",
    "reports",
    "settle",
  ],
  transaction_lines: ["month", "register", "approvals", "payee-category", "reports", "settle"],
  scheduled_transactions: ["scheduled"],
  scheduled_transaction_lines: ["scheduled"],
  assignments: ["month"],
  month_notes: ["month"],
  // What's owed to each category follows these, on the plan.
  shared_category_mappings: ["month", "settle"],
  shared_items: ["month", "register", "approvals", "reports", "settle", "settle-count"],
  tabs: ["month", "register", "approvals", "reports", "settle", "settle-count"],
  settlements: ["settle"],
  settlement_legs: ["settle"],
};

/** Whether only a transaction's cleared mark changed, which nothing but its account's figures and lists of it use. */
function onlyCleared(before: s.Transaction, after: s.Transaction): boolean {
  const columns = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof s.Transaction>;
  return [...columns].every((c) => c === "cleared" || c === "updatedAt" || before[c] === after[c]);
}

function areasOf(change: RowChange): readonly PlanArea[] {
  if (change.table === "transactions" && change.before && change.after && onlyCleared(change.before, change.after)) {
    const areas: PlanArea[] = ["accounts", "register", "reconcile"];
    return change.after.needsReview ? [...areas, "approvals"] : areas;
  }
  return readFrom[change.table];
}

export const affectedAreas = (changes: readonly RowChange[]): PlanArea[] => [...new Set(changes.flatMap(areasOf))];
