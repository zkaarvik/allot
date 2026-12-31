/** Pieces every plan route uses: the plan check, input checks, and the context for a write. */
import { zValidator } from "@hono/zod-validator";
import { and, eq } from "drizzle-orm";
import type { Context, ValidationTargets } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { households, plans, users } from "../../db/schema";
import { AMOUNT_MAX } from "../../domain/limits";
import type { AppEnv } from "../env";
import { apiError } from "../errors";
import { unknownUser } from "../middleware";
import { invalid } from "../services/errors";
import type { WriteContext } from "../services/write";
import { syncWorkflowOf } from "../workflows/start";

/**
 * Finds the user with the verified email and the plan named in the URL, if it's in their household (technical
 * design §5). They're read in one trip to the database, so it goes before `identify`, which then has nothing to read.
 */
export const planScope = createMiddleware<AppEnv>(async (c, next) => {
  const planId = c.req.param("planId") ?? "";
  const [found] = await c.var.db
    .select({ user: users, plan: plans, household: households })
    .from(users)
    .leftJoin(plans, and(eq(plans.id, planId), eq(plans.householdId, users.householdId)))
    .leftJoin(households, eq(households.id, plans.householdId))
    .where(eq(users.email, c.var.email));
  if (!found) return unknownUser(c);
  if (!found.plan || !found.household)
    return apiError(c, 404, "plan_not_found", "This plan doesn't exist in your household.");
  c.set("user", found.user);
  c.set("plan", found.plan);
  c.set("household", found.household);
  await next();
});

/** Checks a request part against a zod schema; a mismatch answers 422 in the standard error shape. */
export function valid<T extends keyof ValidationTargets, S extends z.ZodType>(target: T, schema: S) {
  return zValidator(target, schema, (result, c) => {
    if (!result.success) {
      const issues = result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
      const first = issues[0];
      const message = first ? `${first.path || "The request"}: ${first.message}` : "The request isn't valid.";
      return apiError(c, 422, "invalid_input", message, issues);
    }
  });
}

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,100}$/;

/** The context a service write needs, including the Idempotency-Key header when sent. */
export function writeContext(c: Context<AppEnv>): WriteContext {
  const key = c.req.header("Idempotency-Key");
  if (key !== undefined && !IDEMPOTENCY_KEY.test(key)) {
    throw invalid(
      "idempotency_key_invalid",
      "The Idempotency-Key header must be 8 to 100 letters, digits, hyphens or underscores.",
    );
  }
  const { db, user, plan, household } = c.var;
  return { db, user, planId: plan.id, scope: { plan, timeZone: household.timeZone }, idempotencyKey: key };
}

/** Reusable input schemas. `amount` is one someone enters, and `cents` any other, such as a total. Every amount is whole minor units of the plan's currency (technical design §6.5). */
export const cents = z.number().int().refine(Number.isSafeInteger, "must be a whole number of cents");
export const amount = cents.min(-AMOUNT_MAX, "is too large").max(AMOUNT_MAX, "is too large");
export const date = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "must look like 2026-12-13");
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "must look like 2026-12");
export const currency = z.string().regex(/^[A-Z]{3}$/, "must be an ISO 4217 code, such as CAD");
export const id = z.string().min(1).max(64);

/** The bank sync Workflow from the request's execution context; null where there's none (tests). */
export function syncWorkflow(c: Context<AppEnv>) {
  try {
    return syncWorkflowOf(c.executionCtx);
  } catch {
    // Hono throws when the request has no execution context.
    return null;
  }
}
