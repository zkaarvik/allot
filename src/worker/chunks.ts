import { type SQL, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import * as s from "../db/schema";

/**
 * `column = value`, only checked on the rows something else in the query finds. Beside a list of IDs or a
 * subquery, a plain `eq` on the plan can make SQLite go through every row of the plan instead: the `+` keeps it
 * from using an index for this.
 */
export const checked = (column: SQLiteColumn, value: string): SQL => sql`+${column} = ${value}`;

/**
 * Whether a transaction waits to be approved. The 1 is written into the query because the index for these
 * (`transactions_to_approve`) only covers rows with `needs_review = 1`: production D1 plans a query before it
 * knows its bound values, so with `eq(…, true)` it reads every transaction of the plan. Local D1 doesn't show this.
 */
export const waitsForApproval: SQL = sql`${s.transactions.needsReview} = 1`;

/**
 * Whether a transaction isn't reconciled yet, written into the query for the same reason. The index for these
 * (`transactions_not_reconciled`) is only used beside it, even where `cleared` is compared with another value.
 */
export const notReconciled: SQL = sql`${s.transactions.cleared} <> 'reconciled'`;

/**
 * Whether the bank hasn't posted a transaction yet, written into the query for the same reason: the index for these
 * (`transactions_pending`) is only used beside it.
 */
export const isPending: SQL = sql`${s.transactions.status} = 'pending'`;

/** Whether a column is one of these, however many there are: they go as one bound value. */
export const among = (column: SQLiteColumn | SQL, values: readonly string[]): SQL =>
  sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(values)}))`;

/** Values per `IN (…)` list, within D1's 100 bound values per statement (technical design §19.1). */
export const IN_CHUNK = 90;

/** `items` in lists of at most `IN_CHUNK`, for queries with an `IN (…)` list. */
export function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += IN_CHUNK) out.push(items.slice(i, i + IN_CHUNK));
  return out;
}
