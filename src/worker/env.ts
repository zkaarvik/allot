import type { DrizzleD1Database } from "drizzle-orm/d1";
import type * as schema from "../db/schema";
import type { Household, Plan, User } from "../db/schema";

export type Db = DrizzleD1Database<typeof schema>;

/** Hono's environment for every API route. */
export interface AppEnv {
  Bindings: Env;
  Variables: {
    db: Db;
    /** The email Cloudflare Access verified (or the one chosen in the dev picker). It may be new to Allot. */
    email: string;
    /** Set by the identity middleware on every route that needs a signed-in user. */
    user: User;
    /** Set by the plan middleware on every /plans/:planId route, after checking the household. */
    plan: Plan;
    /** The plan's household, set with `plan`: its time zone decides "today", its country the banks offered. */
    household: Household;
  };
}
