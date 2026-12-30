/** What the activity list and the messages after a change make of a change's `action`, the short name each write is logged with. */

export type BigChange = "settle" | "import" | "delete" | "bulk";

const BIG: Record<string, BigChange> = {
  "settlement.settle": "settle",
  "settlement.undo": "settle",
  "import.file": "import",
  "import.ynab": "import",
  "import.ynab.update": "import",
  "import.ynab.accept": "import",
  "transaction.delete": "delete",
  "transaction.bulk_delete": "delete",
  "scheduled.delete": "delete",
  "category.delete": "delete",
  "group.delete": "delete",
  "rule.delete": "delete",
  "tab.remove": "delete",
  "connection.remove": "delete",
  "account.close_linked": "delete",
  "transaction.bulk_cleared": "bulk",
  "transaction.bulk_categorise": "bulk",
  "transaction.bulk_share": "bulk",
  "transaction.approve_many": "bulk",
  "account.reconcile": "bulk",
  "assign.many": "bulk",
  "category.create_many": "bulk",
};

/** The kind of a change that takes a lot in, or something away; null for an everyday one. */
export const bigChange = (action: string): BigChange | null => BIG[action] ?? null;
