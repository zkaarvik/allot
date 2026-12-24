/**
 * File import, under /api/plans/:planId/import/file (product plan §5.6): the account's remembered CSV
 * columns, and one part of a file, read in the browser, to apply.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { fileImportSchema, importFile } from "../services/fileImport";
import { accountInPlan } from "../services/lookups";
import { valid } from "./shared";

export const importFileRoutes = new Hono<AppEnv>()
  .get("/:accountId", async (c) => {
    const account = await accountInPlan(c.var.db, c.var.plan.id, c.req.param("accountId"));
    return c.json({ mapping: account.csvMapping });
  })
  .post("/", valid("json", fileImportSchema), async (c) =>
    c.json(
      await importFile(
        { db: c.var.db, planId: c.var.plan.id, userId: c.var.user.id, now: Date.now() },
        c.req.valid("json"),
      ),
    ),
  );
