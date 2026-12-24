/**
 * Payee rules, under /api/plans/:planId/rules (product plan §5.4, technical design §8): list, add,
 * change and remove them, and make rules from the plan's history.
 */
import { Hono } from "hono";
import { z } from "zod";
import { ruleMatches } from "../../db/schema";
import type { AppEnv } from "../env";
import { createRule, deleteRule, ruleList, rulesFromHistory, updateRule } from "../services/rules";
import { id, valid, writeContext } from "./shared";

const rule = z.object({
  match: z.enum(ruleMatches),
  pattern: z.string().max(200),
  payee: z.string().max(200).nullish(),
  categoryId: id.nullish(),
  shared: z.boolean().optional(),
  shareBps: z.number().int().min(0).max(10_000).nullish(),
});

export const ruleRoutes = new Hono<AppEnv>()
  .get("/", async (c) => c.json({ rules: await ruleList(c.var.db, c.var.plan.id) }))
  .post("/", valid("json", rule), async (c) => c.json(await createRule(writeContext(c), c.req.valid("json")), 201))
  .post("/from-history", async (c) => c.json(await rulesFromHistory(writeContext(c)), 201))
  .put("/:ruleId", valid("json", rule), async (c) =>
    c.json(await updateRule(writeContext(c), c.req.param("ruleId"), c.req.valid("json"))),
  )
  .delete("/:ruleId", async (c) => c.json(await deleteRule(writeContext(c), c.req.param("ruleId"))));
