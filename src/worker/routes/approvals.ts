/**
 * Approving, under /api/plans/:planId/approvals (technical design §8, product plan §5.2): what waits
 * to be approved in one account or all of them, approving, making two a transfer, joining two that are the same, and dismissing the
 * note about pending transactions the bank removed.
 */
import { Hono } from "hono";
import { z } from "zod";
import { todayIn } from "../../domain/months";
import type { AppEnv } from "../env";
import { approvals } from "../queries/approvals";
import { APPROVE_LIMIT, approve, dismissVanished, joinSame, pairAsTransfer } from "../services/approvals";
import { id, valid, writeContext } from "./shared";

export const approvalRoutes = new Hono<AppEnv>()
  .get(
    "/",
    valid(
      "query",
      z.object({
        accountId: id.optional(),
        /** Only those that still need a category. */
        needsCategory: z.literal("true").optional(),
        cursor: z.string().max(100).optional(),
      }),
    ),
    async (c) => {
      const { needsCategory, ...query } = c.req.valid("query");
      return c.json(
        await approvals(c.var.db, c.var.plan.id, {
          ...query,
          needsCategory: needsCategory === "true",
          today: todayIn(c.var.household.timeZone, Date.now()),
        }),
      );
    },
  )
  .post(
    "/",
    valid(
      "json",
      z.object({
        items: z
          .array(z.object({ transactionId: id, categoryId: id.nullish() }))
          .min(1)
          .max(APPROVE_LIMIT),
      }),
    ),
    async (c) => c.json(await approve(writeContext(c), c.req.valid("json").items)),
  )
  .post(
    "/transfers",
    valid("json", z.object({ transactionId: id, otherTransactionId: id, categoryId: id.nullish() })),
    async (c) => c.json(await pairAsTransfer(writeContext(c), c.req.valid("json")), 201),
  )
  .post("/same", valid("json", z.object({ transactionId: id, sameAsId: id })), async (c) =>
    c.json(await joinSame(writeContext(c), c.req.valid("json"))),
  )
  .post("/vanished/dismiss", valid("json", z.object({ transactionIds: z.array(id).min(1).max(100) })), async (c) =>
    c.json(await dismissVanished(writeContext(c), c.req.valid("json").transactionIds)),
  );
