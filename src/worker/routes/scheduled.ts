/** Scheduled transactions, under /api/plans/:planId/scheduled (product plan §5.3, technical design §8). */
import { Hono } from "hono";
import { z } from "zod";
import { scheduleFrequencies } from "../../db/schema";
import { cents as toCents } from "../../domain/money";
import { todayIn } from "../../domain/months";
import type { AppEnv } from "../env";
import {
  createScheduled,
  deleteScheduled,
  enterDue,
  enterNow,
  scheduledList,
  skipScheduled,
  updateScheduled,
} from "../services/scheduled";
import { cents, date, id, valid, writeContext } from "./shared";

const memo = z.string().max(500).nullish();
const schedule = z
  .object({
    accountId: id,
    transferAccountId: id.nullish(),
    frequency: z.enum(scheduleFrequencies),
    date,
    payee: z.string().max(200).nullish(),
    memo,
    lines: z
      .array(z.object({ categoryId: id.nullable(), amount: cents, memo }))
      .min(1)
      .max(50),
  })
  .transform((input) => ({ ...input, lines: input.lines.map((l) => ({ ...l, amount: toCents(l.amount) })) }));

export const scheduledRoutes = new Hono<AppEnv>()
  .get("/", async (c) =>
    c.json(await scheduledList(c.var.db, c.var.plan.id, todayIn(c.var.household.timeZone, Date.now()))),
  )
  .post("/", valid("json", schedule), async (c) =>
    c.json(await createScheduled(writeContext(c), c.req.valid("json")), 201),
  )
  // Enters what's due; null when the cron, or another open app, already has.
  .post("/due", async (c) => c.json({ result: await enterDue(writeContext(c)) }))
  .put("/:scheduledId", valid("json", schedule), async (c) =>
    c.json(await updateScheduled(writeContext(c), c.req.param("scheduledId"), c.req.valid("json"))),
  )
  .delete("/:scheduledId", async (c) => c.json(await deleteScheduled(writeContext(c), c.req.param("scheduledId"))))
  .post("/:scheduledId/enter", async (c) => c.json(await enterNow(writeContext(c), c.req.param("scheduledId"))))
  .post("/:scheduledId/skip", async (c) => c.json(await skipScheduled(writeContext(c), c.req.param("scheduledId"))));
