import { asc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { households, plans, ynabImports, ynabUploads } from "../../db/schema";
import type { AppEnv } from "../env";
import { updateHousehold } from "../services/settings";
import { valid } from "./shared";

/** The signed-in user, their household's settings, and the plans they can open. */
export const meRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const user = c.var.user;
    const [household, householdPlans] = await Promise.all([
      c.var.db.query.households.findFirst({
        columns: { name: true, bankCountry: true, timeZone: true, importDailyLimit: true },
        where: eq(households.id, user.householdId),
      }),
      c.var.db
        .select({
          id: plans.id,
          name: plans.name,
          personName: plans.personName,
          currency: plans.currency,
          importing: sql<number>`${ynabUploads.planId} IS NOT NULL`,
          followingSince: sql<
            number | null
          >`CASE WHEN ${ynabImports.acceptedAt} IS NULL AND ${ynabImports.ynabPlanId} IS NOT NULL THEN coalesce(${ynabImports.lastUpdateAt}, ${ynabImports.importedAt}) END`,
        })
        .from(plans)
        // Until a YNAB import finishes, the plan holds only part of the data, so its screens wait.
        .leftJoin(ynabUploads, eq(ynabUploads.planId, plans.id))
        .leftJoin(ynabImports, eq(ynabImports.planId, plans.id))
        .where(eq(plans.householdId, user.householdId))
        .orderBy(asc(plans.name)),
    ]);
    return c.json({
      user: { id: user.id, name: user.name, email: user.email },
      household: household ?? { name: "", bankCountry: "CA", timeZone: "America/Vancouver", importDailyLimit: true },
      // `ynabUpdatedAt`: when a plan that follows YNAB last caught up with it. Null for the others.
      plans: householdPlans.map(({ followingSince, ...p }) => ({
        ...p,
        importing: Boolean(p.importing),
        ynabUpdatedAt: followingSince,
      })),
      defaultPlanId: user.defaultPlanId,
    });
  })
  // The household's bank country (for linking banks) and time zone (where "today" is), and whether imports pause at the free daily limit.
  .put(
    "/household",
    valid(
      "json",
      z.object({
        bankCountry: z.string().length(2).optional(),
        timeZone: z.string().min(1).max(100).optional(),
        importDailyLimit: z.boolean().optional(),
      }),
    ),
    async (c) => {
      const household = await updateHousehold(c.var.db, c.var.user, c.req.valid("json"));
      return c.json({
        name: household.name,
        bankCountry: household.bankCountry,
        timeZone: household.timeZone,
        importDailyLimit: household.importDailyLimit,
      });
    },
  );
