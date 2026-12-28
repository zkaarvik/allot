/**
 * Reports, under /api/plans/:planId/reports (product plan §5.7, technical design §13). Every report
 * takes a date range and, where it means something, accounts; the client filters categories itself, except where it
 * asks for one category's spending or lines.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { incomeRows, netWorthRows, reportLines, reportLookups, sameDaysRows, spendingRows } from "../queries/reports";
import { date, id, valid } from "./shared";

const range = z
  .object({
    from: date,
    to: date,
    // A comma-separated list of account ids.
    accounts: z
      .string()
      .optional()
      .transform((v) => (v ? v.split(",").filter(Boolean) : undefined))
      .pipe(z.array(id).max(100).optional()),
  })
  .refine((r) => r.from <= r.to, { message: "The range has to start before it ends." });

export const reportRoutes = new Hono<AppEnv>()
  .get("/lookups", async (c) => c.json(await reportLookups(c.var.db, c.var.plan.id)))
  .get(
    "/spending",
    valid("query", range.and(z.object({ mine: z.enum(["true", "false"]).optional(), categoryId: id.optional() }))),
    async (c) => {
      const q = c.req.valid("query");
      return c.json({
        rows: await spendingRows(c.var.db, c.var.plan.id, {
          from: q.from,
          to: q.to,
          accountIds: q.accounts,
          mine: q.mine === "true",
          categoryId: q.categoryId,
        }),
      });
    },
  )
  // Every month from the range's first, as far in as its last day.
  .get("/same-days", valid("query", range.and(z.object({ mine: z.enum(["true", "false"]).optional() }))), async (c) => {
    const q = c.req.valid("query");
    return c.json({
      rows: await sameDaysRows(c.var.db, c.var.plan.id, {
        from: q.from,
        to: q.to,
        accountIds: q.accounts,
        mine: q.mine === "true",
      }),
    });
  })
  .get("/income", valid("query", range), async (c) => {
    const q = c.req.valid("query");
    return c.json({
      rows: await incomeRows(c.var.db, c.var.plan.id, { from: q.from, to: q.to, accountIds: q.accounts }),
    });
  })
  .get("/net-worth", valid("query", range), async (c) => {
    const q = c.req.valid("query");
    return c.json({
      rows: await netWorthRows(c.var.db, c.var.plan.id, { from: q.from, to: q.to, accountIds: q.accounts }),
    });
  })
  .get(
    "/lines",
    valid(
      "query",
      range.and(
        z.object({
          categoryId: id.optional(),
          payeeId: z.string().optional(),
          only: z.enum(["spending", "savings"]).optional(),
        }),
      ),
    ),
    async (c) => {
      const q = c.req.valid("query");
      // payeeId "none": income with no payee.
      const payeeId = q.payeeId === undefined ? undefined : q.payeeId === "none" ? null : q.payeeId;
      return c.json(
        await reportLines(c.var.db, c.var.plan.id, {
          from: q.from,
          to: q.to,
          accountIds: q.accounts,
          categoryId: q.categoryId,
          payeeId,
          only: q.only,
        }),
      );
    },
  );
