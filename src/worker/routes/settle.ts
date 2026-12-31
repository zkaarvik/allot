/**
 * Settle up, under /api/plans/:planId/settle (product plan §6.3, technical design §11): the screen's
 * read, tabs, moving items between the To share list and tabs, and settling. Either plan in the
 * pair sees and changes the same tabs.
 */
import { Hono } from "hono";
import { z } from "zod";
import { NAME_MAX } from "../../domain/limits";
import type { AppEnv } from "../env";
import { apiError } from "../errors";
import { settlementsPage, settleView, toShareCount } from "../queries/settle";
import { addAllToDefault, createTab, moveItems, updateTab } from "../services/settle";
import { settlementDetails, settlementPreview, settleTab, undoSettlement } from "../services/settlements";
import { pairOfPlan, requirePair } from "../services/sharedItems";
import { id, valid, writeContext } from "./shared";

const name = z.string().trim().min(1).max(NAME_MAX);

export const settleRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const pair = await pairOfPlan(c.var.db, c.var.plan.id);
    if (!pair)
      return apiError(
        c,
        404,
        "not_sharing",
        `${c.var.plan.name} doesn't share expenses with another plan yet. Set it up in Settings.`,
      );
    return c.json(await settleView(c.var.db, pair));
  })
  // The count beside Settle up in the navigation; zero when the plan doesn't share.
  .get("/count", async (c) => {
    const pair = await pairOfPlan(c.var.db, c.var.plan.id);
    return c.json({ sharing: pair !== null, toShare: pair ? await toShareCount(c.var.db, pair.id) : 0 });
  })
  .post("/move", valid("json", z.object({ itemIds: z.array(id).min(1).max(200), tabId: id.nullable() })), async (c) =>
    c.json(await moveItems(writeContext(c), c.req.valid("json"))),
  )
  .post("/add-all", valid("json", z.object({ name: name.optional() })), async (c) =>
    c.json(await addAllToDefault(writeContext(c), c.req.valid("json").name)),
  )
  .post("/tabs", valid("json", z.object({ name })), async (c) =>
    c.json(await createTab(writeContext(c), c.req.valid("json").name), 201),
  )
  .patch(
    "/tabs/:tabId",
    valid("json", z.object({ name: name.optional(), remove: z.boolean().optional() })),
    async (c) => c.json(await updateTab(writeContext(c), c.req.param("tabId"), c.req.valid("json"))),
  )
  .get("/tabs/:tabId/preview", async (c) => c.json(await settlementPreview(c.var.db, c.var.plan, c.req.param("tabId"))))
  .post("/tabs/:tabId/settle", valid("json", z.object({ netA: z.number().int() })), async (c) =>
    c.json(await settleTab(writeContext(c), c.req.param("tabId"), c.req.valid("json")), 201),
  )
  .get("/settlements", valid("query", z.object({ page: z.coerce.number().int().min(1).default(1) })), async (c) => {
    const pair = await requirePair(c.var.db, c.var.plan);
    return c.json(await settlementsPage(c.var.db, pair.id, c.req.valid("query").page));
  })
  .get("/settlements/:settlementId", async (c) =>
    c.json(await settlementDetails(c.var.db, c.var.plan, c.req.param("settlementId"))),
  )
  .post("/settlements/:settlementId/undo", async (c) =>
    c.json(await undoSettlement(writeContext(c), c.req.param("settlementId"))),
  );
