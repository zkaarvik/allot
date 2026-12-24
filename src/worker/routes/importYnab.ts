/**
 * The YNAB import's upload, under /api/plans/:planId/import/ynab (technical design §10.2). The Import
 * page sends `start`, then `clear` until the plan is empty, then each request in order, then `finish`.
 * Each answers the position to send next, so the page always carries on from what's stored.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import {
  clearForImport,
  finishImport,
  type ImportContext,
  importAccounts,
  importAccountsInput,
  importAllowance,
  importAssignments,
  importAssignmentsInput,
  importCategories,
  importCategoriesInput,
  importFinishInput,
  importPayees,
  importPayeesInput,
  importScheduled,
  importScheduledInput,
  importStartInput,
  importStepInput,
  importTotals,
  importTotalsInput,
  importTransactions,
  importTransactionsInput,
  ownData,
  startImport,
} from "../services/importYnab";
import {
  stopFollowing,
  importFigures,
  importReport,
  importStatus,
  reportTransactions,
  unfinishedUpload,
} from "../services/importReport";
import { applyUpdate, followParts, followState, updateInput } from "../services/followYnab";
import { id, month, valid } from "./shared";

type Ctx = { var: { db: ImportContext["db"]; user: ImportContext["user"]; plan: ImportContext["plan"] } };
const context = (c: Ctx): ImportContext => ({ db: c.var.db, user: c.var.user, plan: c.var.plan });
const step = valid("query", importStepInput);

export const importYnabRoutes = new Hono<AppEnv>()
  /** The plan's import and any unfinished one, and how much imports can still write today. */
  .get("/", async (c) => {
    const { db, plan } = c.var;
    const [done, upload, allowance] = await Promise.all([
      importStatus(db, plan.id),
      unfinishedUpload(db, plan.id),
      importAllowance(db, plan.householdId),
    ]);
    return c.json({ import: done, upload, allowance });
  })
  /** The import and its names, for the report (technical design §10.5). */
  .get("/report", async (c) => c.json(await importReport(c.var.db, c.var.plan.id)))
  /** YNAB's figures and Allot's, as text the browser reads and compares. */
  .get("/report/figures", async (c) => c.text(await importFigures(c.var.db, c.var.plan.id)))
  .get("/report/transactions", valid("query", z.object({ month, categoryId: id.optional() })), async (c) =>
    c.json(await reportTransactions(c.var.db, c.var.plan.id, c.req.valid("query"))),
  )
  .post(
    "/stop",
    valid("json", z.object({ revision: z.number().int().min(0), differences: z.number().int().min(0) })),
    async (c) => c.json(await stopFollowing(context(c), c.req.valid("json"))),
  )
  /** The plan's rows as text, for the browser to compare with YNAB's (technical design §10.6). */
  .get("/follow/:part", valid("param", z.object({ part: z.enum(followParts) })), async (c) =>
    c.text(await followState(c.var.db, c.var.plan.id, c.req.valid("param").part)),
  )
  /** Stores one part of an update from YNAB. */
  .post("/update", valid("json", updateInput), async (c) => c.json(await applyUpdate(context(c), c.req.valid("json"))))
  /** What an import would replace: rows that didn't come from YNAB. */
  .get("/own-data", async (c) => c.json(await ownData(c.var.db, c.var.plan.id)))
  .post("/start", valid("json", importStartInput), async (c) =>
    c.json(await startImport(context(c), c.req.valid("json"))),
  )
  .post("/clear", valid("json", z.object({ uploadId: id })), async (c) =>
    c.json(await clearForImport(context(c), c.req.valid("json").uploadId)),
  )
  .post("/accounts", step, valid("json", importAccountsInput), async (c) =>
    c.json(await importAccounts(context(c), c.req.valid("query"), c.req.valid("json"))),
  )
  .post("/categories", step, valid("json", importCategoriesInput), async (c) =>
    c.json(await importCategories(context(c), c.req.valid("query"), c.req.valid("json"))),
  )
  .post("/payees", step, valid("json", importPayeesInput), async (c) =>
    c.json(await importPayees(context(c), c.req.valid("query"), c.req.valid("json"))),
  )
  .post("/transactions", step, valid("json", importTransactionsInput), async (c) =>
    c.json(await importTransactions(context(c), c.req.valid("query"), c.req.valid("json"))),
  )
  .post("/scheduled", step, valid("json", importScheduledInput), async (c) =>
    c.json(await importScheduled(context(c), c.req.valid("query"), c.req.valid("json"))),
  )
  .post("/assignments", step, valid("json", importAssignmentsInput), async (c) =>
    c.json(await importAssignments(context(c), c.req.valid("query"), c.req.valid("json"))),
  )
  .post("/totals", step, valid("json", importTotalsInput), async (c) =>
    c.json(await importTotals(context(c), c.req.valid("query"), c.req.valid("json"))),
  )
  .post("/finish", step, valid("json", importFinishInput), async (c) =>
    c.json(await finishImport(context(c), c.req.valid("query"), c.req.valid("json"))),
  );
