import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "./env";

export type Read = BatchItem<"sqlite"> & PromiseLike<unknown[]>;
type Rows<R> = R extends PromiseLike<infer Found> ? Found : never[];
export type Reads = Record<string, Read | null>;
export type Found<T extends Reads> = { [K in keyof T]: Rows<T[K]> };

/**
 * Reads several things in one trip to the database, all as of the same moment. A trip takes about 45 ms in
 * production and the queries in it hardly any, so reads that don't need each other's answers go together. A read
 * that's null isn't made, and finds nothing. As in any batch, a query can't select two columns with the same name.
 */
export async function together<T extends Reads>(db: Db, reads: T): Promise<Found<T>> {
  const asked = Object.entries(reads).filter((entry): entry is [string, Read] => entry[1] !== null);
  const found = asked.length === 0 ? [] : await db.batch(asked.map(([, read]) => read) as unknown as [Read, ...Read[]]);
  const rows = new Map<string, unknown>(asked.map(([name], i) => [name, found[i]]));
  return Object.fromEntries(Object.keys(reads).map((name) => [name, rows.get(name) ?? []])) as Found<T>;
}
