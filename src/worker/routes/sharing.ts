/**
 * Setting up shared expenses, under /api/sharing (technical design §11): the household's pairs of
 * plans and shared categories, and each plan's mappings and settlement account.
 */
import { Hono } from "hono";
import { z } from "zod";
import { NAME_MAX } from "../../domain/limits";
import type { AppEnv } from "../env";
import {
  createPair,
  createSharedCategories,
  setMappings,
  setSettlementAccount,
  sharingSetup,
  updatePair,
  updateSharedCategory,
} from "../services/sharing";
import { id, valid } from "./shared";

const name = z.string().trim().min(1).max(NAME_MAX);
const bps = z.number().int().min(0).max(10_000);

export const sharingRoutes = new Hono<AppEnv>()
  .get("/", async (c) => c.json(await sharingSetup(c.var.db, c.var.user.householdId)))
  .post("/pairs", valid("json", z.object({ planAId: id, planBId: id })), async (c) => {
    return c.json({ pair: await createPair(c.var.db, c.var.user, c.req.valid("json")) }, 201);
  })
  .put(
    "/pairs/:pairId",
    valid("json", z.object({ usualSplitPlanId: id.nullable(), usualSplitBps: bps })),
    async (c) => {
      return c.json({ pair: await updatePair(c.var.db, c.var.user, c.req.param("pairId"), c.req.valid("json")) });
    },
  )
  .post("/categories", valid("json", z.object({ names: z.array(name).min(1).max(50) })), async (c) => {
    return c.json(
      { sharedCategories: await createSharedCategories(c.var.db, c.var.user, c.req.valid("json").names) },
      201,
    );
  })
  .patch(
    "/categories/:sharedCategoryId",
    valid("json", z.object({ name: name.optional(), archived: z.boolean().optional() })),
    async (c) => {
      return c.json({
        sharedCategory: await updateSharedCategory(
          c.var.db,
          c.var.user,
          c.req.param("sharedCategoryId"),
          c.req.valid("json"),
        ),
      });
    },
  )
  .put(
    "/plans/:planId/mappings",
    valid(
      "json",
      z.object({
        import: z
          .array(z.object({ categoryId: id, sharedCategoryId: id.nullable() }))
          .max(200)
          .optional(),
        settlement: z
          .array(z.object({ sharedCategoryId: id, categoryId: id.nullable() }))
          .max(200)
          .optional(),
      }),
    ),
    async (c) => c.json({ changed: await setMappings(c.var.db, c.var.user, c.var.plan, c.req.valid("json")) }),
  )
  .put("/plans/:planId/settlement-account", valid("json", z.object({ accountId: id.nullable() })), async (c) => {
    return c.json({
      settlementAccountId: await setSettlementAccount(c.var.db, c.var.user, c.var.plan, c.req.valid("json").accountId),
    });
  });
