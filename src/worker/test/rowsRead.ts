import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import * as s from "../../db/schema";

/** A database that notes how many rows each query read, apart from those in a batch. */
export function readsNoted() {
  const reads: { query: string; rows: number }[] = [];
  const statement = (query: string, of: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(of, {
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
  const d1 = new Proxy(env.DB, {
    get(target, key) {
      if (key === "prepare") return (query: string) => statement(query, target.prepare(query));
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  return {
    db: drizzle(d1, { schema: s }),
    /** The rows read by each query that reads this table. */
    of: (table: string) => reads.filter((r) => new RegExp(` (from|join) "${table}"`).test(r.query)).map((r) => r.rows),
  };
}
