import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import * as s from "../../db/schema";

/** A database that notes how many rows each query read, those in a batch included. */
export function readsNoted() {
  const reads: { query: string; rows: number }[] = [];
  /** A batch takes the statements themselves, not what stands in for them here. */
  const itself = new WeakMap<D1PreparedStatement, { query: string; of: D1PreparedStatement }>();
  const statement = (query: string, of: D1PreparedStatement): D1PreparedStatement => {
    const noted = new Proxy(of, {
      get(target, key) {
        if (key === "bind") return (...values: unknown[]) => statement(query, target.bind(...values));
        // `raw` doesn't say how many rows it read, so the query is run once more to count them.
        if (key === "raw")
          return async () => {
            reads.push({ query, rows: (await target.all()).meta.rows_read });
            return target.raw();
          };
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    itself.set(noted, { query, of });
    return noted;
  };
  const d1 = new Proxy(env.DB, {
    get(target, key) {
      if (key === "prepare") return (query: string) => statement(query, target.prepare(query));
      if (key === "batch")
        return async (list: D1PreparedStatement[]) => {
          const asked = list.map((p) => itself.get(p)!);
          const results = await target.batch(asked.map((a) => a.of));
          asked.forEach(({ query }, i) => reads.push({ query, rows: results[i]!.meta.rows_read }));
          return results;
        };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  return {
    db: drizzle(d1, { schema: s }),
    /** The rows read by each query that reads this table. */
    of: (table: string) => reads.filter((r) => new RegExp(` (from|join) "${table}"`).test(r.query)).map((r) => r.rows),
    /** The rows read by each update of this table, to find what to change. */
    updating: (table: string) => reads.filter((r) => r.query.startsWith(`update "${table}"`)).map((r) => r.rows),
    /** The rows read by each delete from this table, those read to check its foreign keys included. */
    deleting: (table: string) => reads.filter((r) => r.query.startsWith(`delete from "${table}"`)).map((r) => r.rows),
  };
}
