/**
 * A change set describes a write as rows before and after. The same description gives the SQL to run,
 * the totals to recalculate, and the undo recipe (technical design §12).
 */
import { and, eq, getTableColumns, getTableName, type SQL, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from "drizzle-orm/sqlite-core";
import * as s from "../../db/schema";
import type { Db } from "../env";
import type { Read } from "../together";

/** The tables a service may change through a change set, with the columns that identify a row. */
export const changeTables = {
  accounts: { table: s.accounts, key: ["id"] },
  category_groups: { table: s.categoryGroups, key: ["id"] },
  categories: { table: s.categories, key: ["id"] },
  payees: { table: s.payees, key: ["id"] },
  payee_names: { table: s.payeeNames, key: ["planId", "bankName"] },
  // Nothing writes these any more, but undoing an older change can.
  payee_rules: { table: s.payeeRules, key: ["id"] },
  transactions: { table: s.transactions, key: ["id"] },
  transaction_lines: { table: s.transactionLines, key: ["id"] },
  scheduled_transactions: { table: s.scheduledTransactions, key: ["id"] },
  scheduled_transaction_lines: { table: s.scheduledTransactionLines, key: ["id"] },
  assignments: { table: s.assignments, key: ["planId", "month", "categoryId"] },
  month_notes: { table: s.monthNotes, key: ["planId", "month"] },
  shared_category_mappings: {
    table: s.sharedCategoryMappings,
    key: ["planId", "kind", "categoryId", "sharedCategoryId"],
  },
  shared_items: { table: s.sharedItems, key: ["id"] },
  tabs: { table: s.tabs, key: ["id"] },
  settlements: { table: s.settlements, key: ["id"] },
  settlement_legs: { table: s.settlementLegs, key: ["settlementId", "planId"] },
} as const;

type Tables = typeof changeTables;
export type TableName = keyof Tables;
export type RowOf<T extends TableName> = Tables[T]["table"]["$inferSelect"];

/** One row's change. `before` null means the row is created; `after` null means it's deleted. */
export type RowChange = {
  [T in TableName]: { table: T; before: RowOf<T> | null; after: RowOf<T> | null };
}[TableName];

export function created<T extends TableName>(table: T, row: RowOf<T>): RowChange {
  return { table, before: null, after: row } as RowChange;
}

export function updated<T extends TableName>(table: T, before: RowOf<T>, after: RowOf<T>): RowChange {
  return { table, before, after } as RowChange;
}

export function deleted<T extends TableName>(table: T, row: RowOf<T>): RowChange {
  return { table, before: row, after: null } as RowChange;
}

/** Rows of one table in a change set, by key. A null value means the change deletes that row. */
export function changedRows<T extends TableName>(
  changes: readonly RowChange[],
  table: T,
): Map<string, RowOf<T> | null> {
  const rows = new Map<string, RowOf<T> | null>();
  for (const change of changes) {
    if (change.table !== table) continue;
    const row = (change.after ?? change.before) as RowOf<T>;
    rows.set(rowKey(table, row), change.after);
  }
  return rows;
}

export function rowKey<T extends TableName>(table: T, row: RowOf<T>): string {
  const values = row as Record<string, unknown>;
  return changeTables[table].key.map((k) => String(values[k])).join("|");
}

function columns(table: TableName): Record<string, SQLiteColumn> {
  return getTableColumns(changeTables[table].table as SQLiteTable) as Record<string, SQLiteColumn>;
}

export function whereKey(table: TableName, row: Record<string, unknown>): SQL {
  const cols = columns(table);
  const conditions = changeTables[table].key.map((k) => eq(cols[k] as SQLiteColumn, row[k]));
  return and(...conditions) as SQL;
}

/** The statement that applies one change. Keys never change: a new key is a delete and a create. */
export function statementFor(db: Db, change: RowChange): BatchItem<"sqlite"> {
  const table = changeTables[change.table].table as SQLiteTable;
  if (change.before === null && change.after !== null) {
    return db.insert(table).values(change.after as never);
  }
  if (change.before !== null && change.after === null) {
    return db.delete(table).where(whereKey(change.table, change.before));
  }
  if (change.before !== null && change.after !== null) {
    if (rowKey(change.table, change.before) !== rowKey(change.table, change.after)) {
      throw new Error(`A change to ${change.table} can't change the row's key.`);
    }
    // Without the key: setting it, even to the same value, makes SQLite check every row that could point at it.
    const key: readonly string[] = changeTables[change.table].key;
    const values = Object.fromEntries(Object.entries(change.after).filter(([column]) => !key.includes(column)));
    return db.update(table).set(values).where(whereKey(change.table, change.before));
  }
  throw new Error("A change needs a row before or after.");
}

type Kind = "create" | "update" | "delete";
type Values = Record<string, unknown>;

interface Group {
  table: TableName;
  kind: Kind;
  changes: RowChange[];
  keys: Set<string>;
  /** Written on its own, in its place. */
  alone: boolean;
}

/** Rows per statement: they go as one JSON value, which D1 limits to 2 MB. */
const ROWS_PER_STATEMENT = 500;

/** For each table: the tables it points at, and the columns that decide whether a row is unique, besides its key. */
const rules = new Map<TableName, { pointsAt: Set<TableName>; unique: Set<string> }>();
function rulesOf(name: TableName) {
  let found = rules.get(name);
  if (!found) {
    const config = getTableConfig(changeTables[name].table as SQLiteTable);
    const names = Object.keys(changeTables) as TableName[];
    const pointedAt = config.foreignKeys.map((f) => f.reference().foreignTable);
    const unique = config.indexes
      .filter((x) => x.config.unique)
      .flatMap((x) => x.config.columns.map((c) => (c as SQLiteColumn).name));
    found = {
      pointsAt: new Set(names.filter((n) => pointedAt.includes(changeTables[n].table as SQLiteTable))),
      unique: new Set(Object.entries(columns(name)).flatMap(([key, c]) => (unique.includes(c.name) ? [key] : []))),
    };
    rules.set(name, found);
  }
  return found;
}

const kindOf = (change: RowChange): Kind =>
  change.before === null ? "create" : change.after === null ? "delete" : "update";

/** Whether a change can be made before a group it comes after, with no row pointing at one that isn't there. */
function canGoBefore(table: TableName, kind: Kind, group: Group): boolean {
  if (table === group.table) return false;
  if (kind === "delete" && rulesOf(group.table).pointsAt.has(table)) return false;
  if (kind !== "delete" && group.kind === "create" && rulesOf(table).pointsAt.has(group.table)) return false;
  return true;
}

/**
 * The statements that apply a change set, with the same result as `statementFor` for each change in turn. Rows of
 * a table that are changed the same way share a statement and go to D1 as one JSON value: a statement a row took
 * several times the 10 ms of CPU time a request has on Cloudflare's free plan, for a few hundred rows.
 */
export function statementsFor(db: Db, changes: readonly RowChange[]): BatchItem<"sqlite">[] {
  const groups: Group[] = [];
  const times = new Map<string, number>();
  for (const change of changes) {
    const { table } = change;
    const kind = kindOf(change);
    const key = rowKey(table, (change.before ?? change.after) as RowOf<TableName>);
    times.set(`${table}|${key}`, (times.get(`${table}|${key}`) ?? 0) + 1);
    const before = change.before as Values | null;
    const after = change.after as Values | null;
    const alone =
      // Rows can hand a unique value on, one to the next, so those keep their order.
      (kind === "update" && [...rulesOf(table).unique].some((c) => before![c] !== after![c])) ||
      // A column that isn't given gets its default, which `statementFor` sees to.
      (kind === "create" && Object.keys(columns(table)).some((c) => after![c] === undefined)) ||
      // `statementFor` refuses it.
      (kind === "update" && key !== rowKey(table, change.after as RowOf<TableName>));

    let home: Group | null = null;
    for (let i = groups.length - 1; i >= 0 && !alone; i--) {
      const group = groups[i]!;
      if (
        group.table === table &&
        group.kind === kind &&
        !group.alone &&
        !group.keys.has(key) &&
        group.changes.length < ROWS_PER_STATEMENT
      ) {
        home = group;
        break;
      }
      if (!canGoBefore(table, kind, group)) break;
    }
    if (home) {
      home.changes.push(change);
      home.keys.add(key);
    } else groups.push({ table, kind, changes: [change], keys: new Set([key]), alone });
  }
  return groups.flatMap((g) =>
    g.changes.length === 1
      ? [statementFor(db, g.changes[0]!)]
      : groupStatement(db, g, (key) => times.get(`${g.table}|${key}`)! > 1),
  );
}

/** One statement for a group's rows. `repeated` says whether a row is changed more than once in the change set. */
function groupStatement(
  db: Db,
  { table: name, kind, changes }: Group,
  repeated: (key: string) => boolean,
): BatchItem<"sqlite">[] {
  const cols = columns(name);
  const table = changeTables[name].table as SQLiteTable;
  const keys: readonly string[] = changeTables[name].key;
  const quoted = (column: string) => `"${cols[column]!.name}"`;
  const stored = (column: string, value: unknown) =>
    value === null || value === undefined ? null : cols[column]!.mapToDriverValue(value);
  const from = (rows: unknown[][]) => sql`json_each(${JSON.stringify(rows)})`;
  const read = (list: readonly string[]) => list.map((_, i) => `value ->> ${i}`).join(", ");

  if (kind === "delete") {
    const rows = changes.map((c) => keys.map((k) => stored(k, (c.before as Values)[k])));
    return [
      db
        .delete(table)
        .where(sql`(${sql.raw(keys.map(quoted).join(", "))}) IN (SELECT ${sql.raw(read(keys))} FROM ${from(rows)})`),
    ];
  }
  if (kind === "create") {
    const all = Object.keys(cols);
    const rows = changes.map((c) => all.map((k) => stored(k, (c.after as Values)[k])));
    // Drizzle's insert from a select names every column of the table, in this order.
    return [db.insert(table).select(sql`SELECT ${sql.raw(read(all))} FROM ${from(rows)}`)];
  }

  // Only the columns that change in some row, which saves D1 the others' indexes. A row that's changed twice sets
  // them all, as its second change was described from the row as it was at first.
  const set = Object.keys(cols).filter(
    (k) =>
      !keys.includes(k) &&
      changes.some((c) => {
        const after = (c.after as Values)[k];
        return (
          after !== undefined &&
          (after !== (c.before as Values)[k] || repeated(rowKey(name, c.before as RowOf<TableName>)))
        );
      }),
  );
  if (set.length === 0) return [];
  const rows = changes.map((c) => {
    const row = {
      ...(c.before as Values),
      ...Object.fromEntries(Object.entries(c.after as Values).filter(([, v]) => v !== undefined)),
    };
    return [...keys, ...set].map((k) => stored(k, row[k]));
  });
  const names = [...keys.map((_, i) => `k${i}`), ...set.map((_, i) => `v${i}`)];
  const values = sql.raw(names.map((n, i) => `value ->> ${i} AS ${n}`).join(", "));
  const assign = Object.fromEntries(set.map((k, i) => [k, sql.raw(`rows.v${i}`)]));
  const match = sql.raw(keys.map((k, i) => `"${getTableName(table)}".${quoted(k)} = rows.k${i}`).join(" AND "));
  return [
    db
      .update(table)
      .set(assign as never)
      .from(sql`(SELECT ${values} FROM ${from(rows)}) AS rows`)
      .where(match),
  ];
}

const storedName = (table: TableName) => `stored ${table}`;

/**
 * Finds the rows a change set is about, as they're stored now, for `storedRowsIn`: one query a table. Not run yet,
 * so they can be read together with other things.
 */
export const storedRowReads = (db: Db, changes: readonly RowChange[]): Record<string, Read> =>
  Object.fromEntries(
    [...new Set(changes.map((c) => c.table))].map((name) => {
      const { table, key } = changeTables[name];
      const cols = columns(name);
      const keys = [...changedRows(changes, name).keys()].map((k) => k.split("|"));
      const own = sql.join(
        key.map((k) => cols[k] as SQLiteColumn),
        sql`, `,
      );
      const wanted = sql.join(
        key.map((_, i) => sql.raw(`value ->> ${i}`)),
        sql`, `,
      );
      const read = db
        .select()
        .from(table as SQLiteTable)
        .where(sql`(${own}) IN (SELECT ${wanted} FROM json_each(${JSON.stringify(keys)}))`);
      return [storedName(name), read];
    }),
  );

/** What `storedRowReads` found: the stored row a change is about, or null when there's none. */
export function storedRowsIn(changes: readonly RowChange[], found: Record<string, unknown[]>) {
  const stored = new Map<string, RowOf<TableName>>();
  for (const name of new Set(changes.map((c) => c.table)))
    for (const row of found[storedName(name)] as RowOf<TableName>[]) stored.set(`${name}|${rowKey(name, row)}`, row);
  return (change: RowChange): RowOf<TableName> | null =>
    stored.get(`${change.table}|${rowKey(change.table, (change.after ?? change.before) as RowOf<TableName>)}`) ?? null;
}
