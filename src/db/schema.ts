import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { CsvMapping } from "../domain/bank/file";

/**
 * Conventions (technical design §7):
 * - IDs are ULIDs (text).
 * - Timestamps are Unix milliseconds (integer). Calendar dates are `YYYY-MM-DD` text; months are `YYYY-MM`.
 * - Money is integer cents.
 */

const timestamps = {
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`),
  updatedAt: integer("updated_at")
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`),
};

export const households = sqliteTable("households", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** ISO 3166-1 alpha-2: the country whose banks Plaid offers when linking. */
  bankCountry: text("bank_country").notNull().default("CA"),
  /** IANA time zone: where "today" is decided for every plan in the household (technical design §6.1). */
  timeZone: text("time_zone").notNull().default("America/Vancouver"),
  /** Whether YNAB imports pause before D1's free daily limit (technical design §10.4). Off for Workers Paid, or locally. */
  importDailyLimit: integer("import_daily_limit", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
});

/** A plan tracks one person's money. It isn't tied to a login (technical design §5). */
export const plans = sqliteTable("plans", {
  id: text("id").primaryKey(),
  householdId: text("household_id")
    .notNull()
    .references(() => households.id),
  name: text("name").notNull(),
  /** Whose money the plan tracks, as used in copy: "You owe Sam $12.40". */
  personName: text("person_name").notNull(),
  /** ISO 4217. Every amount in the plan is in its minor unit (technical design §6.5); fixed once the plan holds money. */
  currency: text("currency").notNull().default("CAD"),
  /** The budget account settlement transactions go into, normally chequing (product plan §6.4). */
  settlementAccountId: text("settlement_account_id").references((): AnySQLiteColumn => accounts.id),
  ...timestamps,
});

export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    householdId: text("household_id")
      .notNull()
      .references(() => households.id),
    /** Lowercased. Matched against the verified Cloudflare Access email. */
    email: text("email").notNull(),
    name: text("name").notNull(),
    /** The plan that opens first for this user. */
    defaultPlanId: text("default_plan_id").references(() => plans.id),
    ...timestamps,
  },
  (t) => [uniqueIndex("users_email_unique").on(t.email)],
);

export type User = typeof users.$inferSelect;
export type Household = typeof households.$inferSelect;
export type Plan = typeof plans.$inferSelect;

// ---- M1: budget core (technical design §7) ----

/**
 * The write lock (technical design §6.4): every batch that changes money inserts the plan's next revision
 * first. A second writer that read the same revision fails on the primary key, and its batch rolls back.
 */
export const planRevisions = sqliteTable(
  "plan_revisions",
  {
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    revision: integer("revision").notNull(),
    createdAt: timestamps.createdAt,
  },
  (t) => [primaryKey({ columns: [t.planId, t.revision] })],
);

export const accountKinds = [
  "chequing",
  "savings",
  "cash",
  "credit_card",
  "line_of_credit",
  "investment",
  "mortgage",
  "loan",
  "other_asset",
  "other_liability",
] as const;
export type AccountKind = (typeof accountKinds)[number];

export const accounts = sqliteTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    name: text("name").notNull(),
    kind: text("kind", { enum: accountKinds }).notNull(),
    /** Budget accounts feed the plan; tracking accounts count toward net worth only (product plan §4.1). */
    onBudget: integer("on_budget", { mode: "boolean" }).notNull(),
    closed: integer("closed", { mode: "boolean" }).notNull().default(false),
    sort: integer("sort").notNull().default(0),
    lastReconciledAt: integer("last_reconciled_at"),
    lastReconciledBalance: integer("last_reconciled_balance"),
    ynabId: text("ynab_id"),
    /** The columns of this account's bank CSV files, remembered from the last import (`CsvMapping`, product plan §5.6). */
    csvMapping: text("csv_mapping", { mode: "json" }).$type<CsvMapping>(),
    ...timestamps,
  },
  // With the id, so adding up every account's balance (a rebuild, an import) needs no sort of every transaction.
  (t) => [index("accounts_plan").on(t.planId, t.id)],
);

/**
 * Each account's stored balances (technical design §6.2). Derived, like the monthly totals: a rebuild
 * rewrites them. Apart from `accounts`, whose rows are put back whole by undo. No row means all zero.
 */
export const accountTotals = sqliteTable("account_totals", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  balance: integer("balance").notNull(),
  /** Everything but what's uncleared, reconciled included. */
  clearedBalance: integer("cleared_balance").notNull(),
  /** Transactions waiting to be approved. */
  toApprove: integer("to_approve").notNull(),
});

export const categoryGroups = sqliteTable("category_groups", {
  id: text("id").primaryKey(),
  planId: text("plan_id")
    .notNull()
    .references(() => plans.id),
  name: text("name").notNull(),
  sort: integer("sort").notNull().default(0),
  hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
  /** A deleted group stays while its deleted categories point at it, for their history and undo. */
  deletedAt: integer("deleted_at"),
  /** Groups the app manages: the plan's income category. */
  system: text("system", { enum: ["income"] }),
  ...timestamps,
});

export const categoryRoles = ["spending", "income"] as const;

export const categories = sqliteTable("categories", {
  id: text("id").primaryKey(),
  planId: text("plan_id")
    .notNull()
    .references(() => plans.id),
  groupId: text("group_id")
    .notNull()
    .references(() => categoryGroups.id),
  name: text("name").notNull(),
  /** How the budget engine treats the category (domain/budget.ts). */
  role: text("role", { enum: categoryRoles }).notNull().default("spending"),
  sort: integer("sort").notNull().default(0),
  hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
  deletedAt: integer("deleted_at"),
  monthlyTarget: integer("monthly_target"),
  ynabId: text("ynab_id"),
  ...timestamps,
});

export const payees = sqliteTable(
  "payees",
  {
    id: text("id").primaryKey(),
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    name: text("name").notNull(),
    ynabId: text("ynab_id"),
    ...timestamps,
  },
  (t) => [uniqueIndex("payees_plan_name").on(t.planId, t.name)],
);

/**
 * The payee someone gave what a bank calls by a name (product plan §5.4), for the next transaction from there.
 * `bank_name` is the name in the bank's text, as `bankNameKey` has it.
 */
export const payeeNames = sqliteTable(
  "payee_names",
  {
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    bankName: text("bank_name").notNull(),
    payeeId: text("payee_id")
      .notNull()
      .references(() => payees.id),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.planId, t.bankName] }), index("payee_names_payee").on(t.payeeId)],
);

export const ruleMatches = ["exact", "starts_with", "contains"] as const;

/**
 * A payee rule (product plan §5.4): bank text that matches its pattern gets its payee and category.
 * The pattern is stored normalized (lower case, single spaces). A rule can also mark what it matches
 * as shared, at its own split (product plan §6.1).
 */
export const payeeRules = sqliteTable(
  "payee_rules",
  {
    id: text("id").primaryKey(),
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    match: text("match", { enum: ruleMatches }).notNull(),
    pattern: text("pattern").notNull(),
    /** The payee to use instead of the bank's name; null keeps the cleaned name. */
    payeeId: text("payee_id").references(() => payees.id),
    categoryId: text("category_id").references(() => categories.id),
    /** Marks what the rule matches as shared (To share). */
    shared: integer("shared", { mode: "boolean" }).notNull().default(false),
    /** The payer's share for a shared match, in basis points; null uses the usual split. */
    shareBps: integer("share_bps"),
    ...timestamps,
  },
  (t) => [uniqueIndex("payee_rules_plan_pattern").on(t.planId, t.match, t.pattern)],
);

export const transactionSources = ["manual", "bank", "file", "ynab", "settlement", "adjustment"] as const;

/** The money movement in one account. Its lines carry the categories (technical design §7). */
export const transactions = sqliteTable(
  "transactions",
  {
    id: text("id").primaryKey(),
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    date: text("date").notNull(),
    amount: integer("amount").notNull(),
    payeeId: text("payee_id").references(() => payees.id),
    /** The payee text as the bank or file gave it, before rules. */
    payeeRaw: text("payee_raw"),
    memo: text("memo"),
    status: text("status", { enum: ["pending", "posted"] })
      .notNull()
      .default("posted"),
    cleared: text("cleared", { enum: ["uncleared", "cleared", "reconciled"] })
      .notNull()
      .default("uncleared"),
    /** Waiting to be approved in its account (D30). */
    needsReview: integer("needs_review", { mode: "boolean" }).notNull().default(false),
    /** The other side of a transfer. */
    transferTransactionId: text("transfer_transaction_id"),
    scheduledId: text("scheduled_id"),
    source: text("source", { enum: transactionSources }).notNull().default("manual"),
    /** The bank's or file's own ID (or a derived one). YNAB rows have none: their `id` is made from YNAB's. */
    externalId: text("external_id"),
    pendingExternalId: text("pending_external_id"),
    /** The bank account it came from, for bank rows (technical design §9). */
    connectionAccountId: text("connection_account_id").references(() => connectionAccounts.id),
    /**
     * When the bank removed it while it was pending (a released hold). Its account notes the removal
     * until someone dismisses the note, which clears this.
     */
    vanishedAt: integer("vanished_at"),
    deletedAt: integer("deleted_at"),
    createdBy: text("created_by").references(() => users.id),
    ...timestamps,
  },
  (t) => [
    index("transactions_account_date").on(t.accountId, t.date),
    /** Every account's register, a page at a time, newest first. */
    index("transactions_plan_date").on(t.planId, t.date, t.id),
    uniqueIndex("transactions_dedup")
      .on(t.accountId, t.source, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    /** What waits to be approved, newest first. */
    index("transactions_to_approve")
      .on(t.planId, t.date, t.id)
      .where(sql`${t.needsReview} = 1 AND ${t.deletedAt} IS NULL`),
    /**
     * A payee's history, for the category suggested while approving, and whether it has any, for the payees
     * suggested while typing. `deleted_at` is a column of it, not a condition on it: deleting a payee looks here
     * for transactions that still point at it, and SQLite can't use a partial index for that.
     */
    index("transactions_payee_date").on(t.payeeId, t.deletedAt, t.date),
    index("transactions_vanished")
      .on(t.planId, t.accountId)
      .where(sql`${t.vanishedAt} IS NOT NULL`),
  ],
);

/** A transaction's lines always add up to its amount. An ordinary transaction has one line. */
export const transactionLines = sqliteTable(
  "transaction_lines",
  {
    id: text("id").primaryKey(),
    transactionId: text("transaction_id")
      .notNull()
      .references(() => transactions.id),
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    /** Null for a transfer between budget accounts, or a line that needs a category. */
    categoryId: text("category_id").references(() => categories.id),
    amount: integer("amount").notNull(),
    memo: text("memo"),
    /** The transaction's month, copied here for fast totals. */
    month: text("month").notNull(),
    ...timestamps,
  },
  (t) => [
    index("lines_plan_category_month").on(t.planId, t.categoryId, t.month),
    // What a change to the totals reads: every category's lines from a month on.
    index("lines_plan_month").on(t.planId, t.month),
    index("lines_transaction").on(t.transactionId),
  ],
);

/** How often a scheduled transaction repeats. "never" is a one-off. Same names as YNAB's. */
export const scheduleFrequencies = [
  "never",
  "daily",
  "weekly",
  "everyOtherWeek",
  "twiceAMonth",
  "every4Weeks",
  "monthly",
  "everyOtherMonth",
  "every3Months",
  "every4Months",
  "twiceAYear",
  "yearly",
  "everyOtherYear",
] as const;

/** A transaction that repeats, or is due once. Its lines carry the categories, as with transactions. */
export const scheduledTransactions = sqliteTable(
  "scheduled_transactions",
  {
    id: text("id").primaryKey(),
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    /** The other account, for a scheduled transfer. */
    transferAccountId: text("transfer_account_id").references(() => accounts.id),
    frequency: text("frequency", { enum: scheduleFrequencies }).notNull(),
    /** The first date in the schedule; later dates follow from it and the frequency. */
    firstDate: text("first_date").notNull(),
    nextDate: text("next_date").notNull(),
    amount: integer("amount").notNull(),
    payeeId: text("payee_id").references(() => payees.id),
    memo: text("memo"),
    /** Set on rows brought in from YNAB, so an import can be cleared and run again. */
    ynabId: text("ynab_id"),
    deletedAt: integer("deleted_at"),
    createdBy: text("created_by").references(() => users.id),
    ...timestamps,
  },
  (t) => [index("scheduled_plan_next_date").on(t.planId, t.nextDate)],
);

/** A scheduled transaction's lines always add up to its amount. An ordinary one has one line. */
export const scheduledTransactionLines = sqliteTable(
  "scheduled_transaction_lines",
  {
    id: text("id").primaryKey(),
    scheduledId: text("scheduled_id")
      .notNull()
      .references(() => scheduledTransactions.id),
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    /** Null for a transfer between budget accounts, or a line that needs a category. */
    categoryId: text("category_id").references(() => categories.id),
    amount: integer("amount").notNull(),
    memo: text("memo"),
    ...timestamps,
  },
  (t) => [index("scheduled_lines_scheduled").on(t.scheduledId)],
);

/** What the user assigned to a category in a month. The budget engine's other input. */
export const assignments = sqliteTable(
  "assignments",
  {
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    month: text("month").notNull(),
    categoryId: text("category_id")
      .notNull()
      .references(() => categories.id),
    amount: integer("amount").notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.planId, t.month, t.categoryId] })],
);

/** Stored totals per category per month (technical design §6.2). Derived: a rebuild rewrites them. */
export const categoryMonths = sqliteTable(
  "category_months",
  {
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    month: text("month").notNull(),
    categoryId: text("category_id")
      .notNull()
      .references(() => categories.id),
    assigned: integer("assigned").notNull(),
    activity: integer("activity").notNull(),
    available: integer("available").notNull(),
    /** The shortfall at month end, taken from next month's "Waiting for a job". */
    overspent: integer("overspent").notNull(),
  },
  (t) => [primaryKey({ columns: [t.planId, t.month, t.categoryId] })],
);

/** Stored totals per plan per month. "Waiting for a job" is fundsToDate less everything ever assigned. */
export const planMonths = sqliteTable(
  "plan_months",
  {
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    month: text("month").notNull(),
    income: integer("income").notNull(),
    /** Activity in lines that need a category this month. */
    uncategorised: integer("uncategorised").notNull(),
    /** What's left in "Needs a category" at month end; negative when it's overspent. */
    uncategorisedAvailable: integer("uncategorised_available").notNull(),
    /** Transactions this month that need a category. */
    uncategorisedCount: integer("uncategorised_count").notNull().default(0),
    assigned: integer("assigned").notNull(),
    overspentIn: integer("overspent_in").notNull(),
    fundsToDate: integer("funds_to_date").notNull(),
  },
  (t) => [primaryKey({ columns: [t.planId, t.month] })],
);

/**
 * A note per plan per month (product plan §5.1). Kept apart from `plan_months`, which is derived and
 * can be rewritten or removed by a rebuild.
 */
export const monthNotes = sqliteTable(
  "month_notes",
  {
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    month: text("month").notNull(),
    notes: text("notes").notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.planId, t.month] })],
);

/** Every service write records what happened and how to undo it (technical design §12). */
export const activityLog = sqliteTable(
  "activity_log",
  {
    id: text("id").primaryKey(),
    householdId: text("household_id")
      .notNull()
      .references(() => households.id),
    planId: text("plan_id").references(() => plans.id),
    actorUserId: text("actor_user_id").references(() => users.id),
    at: integer("at").notNull(),
    action: text("action").notNull(),
    summary: text("summary").notNull(),
    /** The undo recipe as JSON: before-images of changed rows, and the ids of created rows. */
    undo: text("undo", { mode: "json" }),
    undoable: integer("undoable", { mode: "boolean" }).notNull().default(false),
    undoneBy: text("undone_by"),
  },
  (t) => [index("activity_plan_at").on(t.planId, t.at)],
);

/**
 * A plan's YNAB import (technical design §10.5): YNAB's own figures from the file, kept for the
 * report that compares them with Allot's, and the acceptance. One row per plan; a new import replaces it.
 * Until it's accepted, the plan follows YNAB: updates bring in what changed there (§10.6).
 */
export const ynabImports = sqliteTable("ynab_imports", {
  planId: text("plan_id")
    .primaryKey()
    .references(() => plans.id),
  /** The YNAB plan's name, as the file gives it. */
  ynabPlanName: text("ynab_plan_name").notNull(),
  importedAt: integer("imported_at").notNull(),
  importedBy: text("imported_by")
    .notNull()
    .references(() => users.id),
  /** `YnabFigures` from `domain/ynab/map.ts`, as JSON: from the import, or the last update since. */
  figures: text("figures").notNull(),
  /** The YNAB plan it came from, so an update reads the same one (technical design §10.6). */
  ynabPlanId: text("ynab_plan_id"),
  /** When the plan last caught up with YNAB. Null when it hasn't since the import. */
  lastUpdateAt: integer("last_update_at"),
  /**
   * The `updated_at` the import and each update gave the rows they wrote, as a JSON array. A row with any
   * other was changed in Allot since, and an update leaves it alone.
   */
  stamps: text("stamps").notNull().default("[]"),
  acceptedAt: integer("accepted_at"),
  acceptedBy: text("accepted_by").references(() => users.id),
  /** The last day of YNAB's data, set when the plan stops following it: where banks take over (technical design §9.7). */
  cutOverDate: text("cut_over_date"),
});

/**
 * A YNAB import that hasn't finished (technical design §10.4). It can take days on Cloudflare's free
 * plan; until it finishes the plan holds part of the data, so nothing else may change the plan.
 */
export const ynabUploads = sqliteTable("ynab_uploads", {
  planId: text("plan_id")
    .primaryKey()
    .references(() => plans.id),
  /** Made by the browser that has the data. A new import has a new one, which stops the old one. */
  uploadId: text("upload_id").notNull(),
  ynabPlanName: text("ynab_plan_name").notNull(),
  ynabPlanId: text("ynab_plan_id"),
  /** The next request to store, from 1. 0 while the plan is being cleared. */
  position: integer("position").notNull().default(0),
  /** How many requests there are before the last step. 0 only clears the plan. */
  total: integer("total").notNull(),
  startedAt: integer("started_at").notNull(),
  startedBy: text("started_by")
    .notNull()
    .references(() => users.id),
});

/** Rows the YNAB import has written each day, in UTC as Cloudflare's daily limit is, for every plan together. */
export const importUsage = sqliteTable("import_usage", {
  day: text("day").primaryKey(),
  rowsWritten: integer("rows_written").notNull(),
});

// ---- M3: bank connections (technical design §7 and §9) ----

/** `file`: one per account that has had a bank file imported, so its rows have a source like any bank's (product plan §5.6). */
export const connectionProviders = ["plaid", "extension", "fake", "simplefin", "file"] as const;
export type ConnectionProvider = (typeof connectionProviders)[number];

export const connectionStatuses = [
  "ok",
  /** "Stop syncing": no syncs, webhooks ignored, the token kept (T3). */
  "paused",
  "login_required",
  "pending_expiration",
  "pending_disconnect",
  /** A sync still failed after its retries; "Sync now" tries again. */
  "error",
  /** The person withdrew access at the bank. */
  "revoked",
  /** Removed at the provider; the token is deleted and the row kept for the Item count and history. */
  "removed",
] as const;
export type ConnectionStatus = (typeof connectionStatuses)[number];

/** One login at one bank, through one provider: a Plaid Item, a Fake institution, an extension's bank. */
export const connections = sqliteTable(
  "connections",
  {
    id: text("id").primaryKey(),
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    provider: text("provider", { enum: connectionProviders }).notNull(),
    /** The provider's ID for the login (Plaid's item_id). Webhooks find the connection by it. */
    providerItemId: text("provider_item_id").notNull(),
    institutionId: text("institution_id"),
    institutionName: text("institution_name").notNull(),
    /** AES-256-GCM, bound to the connection ID (§9.4). Null for push providers and once removed. */
    accessTokenEnc: text("access_token_enc"),
    /** Where the next sync starts. Saved in the same batch as the page it follows (§9.2). */
    cursor: text("cursor"),
    status: text("status", { enum: connectionStatuses }).notNull().default("ok"),
    /** The provider's error code or message behind the status, for the Connections screen. */
    statusDetail: text("status_detail"),
    lastSyncedAt: integer("last_synced_at"),
    lastAttemptAt: integer("last_attempt_at"),
    /** When the bank said it has accounts Allot hasn't been given (Plaid's NEW_ACCOUNTS_AVAILABLE); cleared once offered through update mode. */
    newAccountsAt: integer("new_accounts_at"),
    removedAt: integer("removed_at"),
    createdBy: text("created_by").references(() => users.id),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("connections_provider_item").on(t.provider, t.providerItemId),
    index("connections_plan").on(t.planId),
  ],
);

/** An account at the bank, as the provider lists it, with the last balance it gave. */
export const connectionAccounts = sqliteTable(
  "connection_accounts",
  {
    id: text("id").primaryKey(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id),
    providerAccountId: text("provider_account_id").notNull(),
    name: text("name").notNull(),
    mask: text("mask"),
    type: text("type"),
    subtype: text("subtype"),
    /** ISO 4217; null when the bank doesn't say (taken as the plan's). Another currency can't feed an account. */
    currency: text("currency"),
    balanceCurrent: integer("balance_current"),
    balanceAvailable: integer("balance_available"),
    balanceAt: integer("balance_at"),
    ...timestamps,
  },
  (t) => [uniqueIndex("connection_accounts_provider").on(t.connectionId, t.providerAccountId)],
);

/**
 * Which bank account feeds an Allot account, and from when (§9.1). One active source per account at a
 * time: switching closes one row (`active_to`) and opens another on the same date.
 */
export const accountSources = sqliteTable(
  "account_sources",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    connectionAccountId: text("connection_account_id")
      .notNull()
      .references(() => connectionAccounts.id),
    /** The first date this source supplies. */
    activeFrom: text("active_from").notNull(),
    /** The day after the last date it supplied; null while it's the active source. */
    activeTo: text("active_to"),
    ...timestamps,
  },
  (t) => [
    index("account_sources_account").on(t.accountId),
    uniqueIndex("account_sources_one_active")
      .on(t.accountId)
      .where(sql`${t.activeTo} IS NULL`),
    index("account_sources_connection_account").on(t.connectionAccountId),
  ],
);

/** Webhooks received, to drop repeats and for debugging (§9.4). */
export const webhookEvents = sqliteTable(
  "webhook_events",
  {
    id: text("id").primaryKey(),
    provider: text("provider", { enum: connectionProviders }).notNull(),
    providerItemId: text("provider_item_id"),
    /** The provider's code, "SYNC_UPDATES_AVAILABLE". */
    code: text("code").notNull(),
    /** SHA-256 of the body, hex. The same body twice is one event. */
    bodyHash: text("body_hash").notNull(),
    receivedAt: integer("received_at").notNull(),
    processedAt: integer("processed_at"),
  },
  (t) => [uniqueIndex("webhook_events_body").on(t.provider, t.bodyHash)],
);

export type Connection = typeof connections.$inferSelect;

export type Account = typeof accounts.$inferSelect;
export type CategoryGroup = typeof categoryGroups.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type Transaction = typeof transactions.$inferSelect;
export type TransactionLine = typeof transactionLines.$inferSelect;
export type ScheduledTransaction = typeof scheduledTransactions.$inferSelect;
export type ScheduledTransactionLine = typeof scheduledTransactionLines.$inferSelect;
export type PayeeRule = typeof payeeRules.$inferSelect;

/**
 * Mutations sent with an Idempotency-Key header (technical design §8). The key is stored in the same
 * batch as the write, so a retry after a lost response replays the result instead of writing twice.
 * Keys older than 24 hours are removed.
 */
export const idempotencyKeys = sqliteTable(
  "idempotency_keys",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    key: text("key").notNull(),
    /** The JSON the write returned. */
    response: text("response").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

// ---- M5: shared expenses and settle up (technical design §11) ----

/** A category both plans count shared spending in, such as Groceries; each plan maps its own categories to it. */
export const sharedCategories = sqliteTable(
  "shared_categories",
  {
    id: text("id").primaryKey(),
    householdId: text("household_id")
      .notNull()
      .references(() => households.id),
    name: text("name").notNull(),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    ...timestamps,
  },
  (t) => [uniqueIndex("shared_categories_household_name").on(t.householdId, t.name)],
);

export const sharedMappingKinds = ["import", "settlement"] as const;
export type SharedMappingKind = (typeof sharedMappingKinds)[number];

/**
 * How a plan's own categories meet the shared ones (technical design §11). `import`: a line in the
 * plan's category is shared in this shared category (many own categories to one). `settlement`: a
 * settlement line for this shared category goes into this own category (one per shared category).
 */
export const sharedCategoryMappings = sqliteTable(
  "shared_category_mappings",
  {
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    kind: text("kind", { enum: sharedMappingKinds }).notNull(),
    categoryId: text("category_id")
      .notNull()
      .references(() => categories.id),
    sharedCategoryId: text("shared_category_id")
      .notNull()
      .references(() => sharedCategories.id),
    ...timestamps,
  },
  (t) => [
    primaryKey({ columns: [t.planId, t.kind, t.categoryId, t.sharedCategoryId] }),
    uniqueIndex("shared_mappings_import")
      .on(t.planId, t.categoryId)
      .where(sql`kind = 'import'`),
    uniqueIndex("shared_mappings_settlement")
      .on(t.planId, t.sharedCategoryId)
      .where(sql`kind = 'settlement'`),
  ],
);

/** Two plans that share expenses (technical design §11). v1 has one pair; more can be added without changes. */
export const sharingPairs = sqliteTable(
  "sharing_pairs",
  {
    id: text("id").primaryKey(),
    householdId: text("household_id")
      .notNull()
      .references(() => households.id),
    planAId: text("plan_a_id")
      .notNull()
      .references(() => plans.id),
    planBId: text("plan_b_id")
      .notNull()
      .references(() => plans.id),
    /** The plan whose share `usualSplitBps` is; null means 50/50. */
    usualSplitPlanId: text("usual_split_plan_id").references(() => plans.id),
    usualSplitBps: integer("usual_split_bps").notNull().default(5000),
    ...timestamps,
  },
  (t) => [uniqueIndex("sharing_pairs_plans").on(t.planAId, t.planBId)],
);

export const tabStatuses = ["open", "closed"] as const;

/** A tab gathers shared items until it's settled (product plan §6.3). Each pair has one default tab. */
export const tabs = sqliteTable(
  "tabs",
  {
    id: text("id").primaryKey(),
    sharingPairId: text("sharing_pair_id")
      .notNull()
      .references(() => sharingPairs.id),
    name: text("name").notNull(),
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    status: text("status", { enum: tabStatuses }).notNull().default("open"),
    closedAt: integer("closed_at"),
    closedBy: text("closed_by").references(() => users.id),
    ...timestamps,
  },
  (t) => [index("tabs_pair").on(t.sharingPairId, t.status)],
);

/**
 * A shared line, or a cash item with no line (product plan §6.1). Its state is derived: no tab is
 * To share, an open tab On a tab, a closed tab Settled.
 */
export const sharedItems = sqliteTable(
  "shared_items",
  {
    id: text("id").primaryKey(),
    sharingPairId: text("sharing_pair_id")
      .notNull()
      .references(() => sharingPairs.id),
    lineId: text("line_id")
      .notNull()
      .references(() => transactionLines.id),
    payerPlanId: text("payer_plan_id")
      .notNull()
      .references(() => plans.id),
    date: text("date").notNull(),
    description: text("description").notNull(),
    /** The line's own amount as a cost (positive) or refund (negative), when it was shared. */
    originalAmount: integer("original_amount").notNull(),
    /** The part that's shared: the whole line, or less for partial sharing. */
    sharedAmount: integer("shared_amount").notNull(),
    /** The payer's own share in basis points. */
    payerShareBps: integer("payer_share_bps").notNull(),
    /** Null until the payer's category is mapped to a shared one; needed before it goes on a tab. */
    sharedCategoryId: text("shared_category_id").references(() => sharedCategories.id),
    tabId: text("tab_id").references(() => tabs.id),
    ...timestamps,
  },
  (t) => [uniqueIndex("shared_items_line").on(t.lineId), index("shared_items_pair_tab").on(t.sharingPairId, t.tabId)],
);

export const settlementStatuses = ["done", "undone"] as const;

/** One settling of a tab (product plan §6.4). Undone settlements stay, so a tab can be settled again. */
export const settlements = sqliteTable(
  "settlements",
  {
    id: text("id").primaryKey(),
    tabId: text("tab_id")
      .notNull()
      .references(() => tabs.id),
    attempt: integer("attempt").notNull(),
    status: text("status", { enum: settlementStatuses }).notNull().default("done"),
    /** What was settled: the items, balances and lines, as the preview showed them. */
    snapshot: text("snapshot", { mode: "json" }).notNull(),
    createdBy: text("created_by").references(() => users.id),
    ...timestamps,
  },
  (t) => [uniqueIndex("settlements_tab_attempt").on(t.tabId, t.attempt)],
);

/** A settlement's transaction in one plan. */
export const settlementLegs = sqliteTable(
  "settlement_legs",
  {
    settlementId: text("settlement_id")
      .notNull()
      .references(() => settlements.id),
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    transactionId: text("transaction_id")
      .notNull()
      .references(() => transactions.id),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    amount: integer("amount").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.settlementId, t.planId] }),
    index("settlement_legs_transaction").on(t.transactionId),
  ],
);

export const backupStatuses = ["running", "done", "failed"] as const;

/** Each backup made, for its status in Settings (technical design §16). Not in the backups themselves. */
export const backups = sqliteTable("backups", {
  /** Its folder in R2. */
  name: text("name").primaryKey(),
  status: text("status", { enum: backupStatuses }).notNull().default("running"),
  startedAt: integer("started_at").notNull(),
  finishedAt: integer("finished_at"),
  /** Whether nothing changed while it was made. Null until it's done. */
  clean: integer("clean", { mode: "boolean" }),
  rows: integer("rows"),
  bytes: integer("bytes"),
  /** What stopped it, for whoever looks into it. */
  error: text("error"),
});

export type Backup = typeof backups.$inferSelect;
export type SharingPair = typeof sharingPairs.$inferSelect;
export type SharedCategory = typeof sharedCategories.$inferSelect;
export type Tab = typeof tabs.$inferSelect;
export type SharedItem = typeof sharedItems.$inferSelect;
export type Settlement = typeof settlements.$inferSelect;
export type SettlementLeg = typeof settlementLegs.$inferSelect;
