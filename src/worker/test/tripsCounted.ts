import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import * as s from "../../db/schema";

/** A database, counting the batches and the queries made on their own. */
export function tripsCounted() {
  const trips = { batches: 0, alone: 0 };
  const counted = new Proxy(env.DB, {
    get(target, key) {
      if (key === "batch") return (statements: D1PreparedStatement[]) => (trips.batches++, target.batch(statements));
      if (key === "prepare")
        return (query: string) => {
          const statement = target.prepare(query);
          const bind = statement.bind.bind(statement);
          statement.bind = (...values: unknown[]) => {
            const bound = bind(...values);
            const raw = bound.raw.bind(bound);
            bound.raw = (options: never) => (trips.alone++, raw(options));
            return bound;
          };
          return statement;
        };
      return Reflect.get(target, key) as unknown;
    },
  });
  return { counted: drizzle(counted, { schema: s }), trips };
}
