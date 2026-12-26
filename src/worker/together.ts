import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "./env";

type Read = BatchItem<"sqlite"> & PromiseLike<unknown[]>;
type Rows<R> = R extends PromiseLike<infer Found> ? Found : never[];

/**
 * Reads several things in one trip to the database, all as of the same moment. A trip takes about 45 ms in
 * production and the queries in it hardly any, so reads that don't need each other's answers go together. A read
 * that's null isn't made, and finds nothing. As in any batch, a query can't select two columns with the same name.
 */
export async function together<T extends Record<string, Read | null>>(
  db: Db,
  reads: T,
): Promise<{ [K in keyof T]: Rows<T[K]> }> {
  const asked = Object.entries(reads).filter((entry): entry is [string, Read] => entry[1] !== null);
  const found = asked.length === 0 ? [] : await db.batch(asked.map(([, read]) => read) as unknown as [Read, ...Read[]]);
  const rows = new Map<string, unknown>(asked.map(([name], i) => [name, found[i]]));
  return Object.fromEntries(Object.keys(reads).map((name) => [name, rows.get(name) ?? []])) as {
    [K in keyof T]: Rows<T[K]>;
  };
}
