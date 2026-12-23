/**
 * Bank connections, under /api/plans/:planId/connections (technical design §8 and §9): link a bank,
 * choose what each of its accounts feeds, sign in again (update mode), and sync. Plaid links once its
 * secrets are set; the Fake bank only in development.
 */
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import * as s from "../../db/schema";
import type { AppEnv } from "../env";
import { apiError } from "../errors";
import {
  type ConnectionContext,
  availableProviders,
  completeLink,
  finishUpdateLink,
  linkAccount,
  listConnections,
  pauseConnection,
  plaidItemCount,
  removeConnection,
  resumeConnection,
  startLink,
  requestSync,
  startUpdateLink,
  unlinkAccount,
} from "../services/connections";
import { date, id, syncWorkflow, valid } from "./shared";

type Ctx = { env: Env; var: { db: ConnectionContext["db"]; user: s.User; plan: s.Plan }; req: { url: string } };
const context = (c: Ctx): ConnectionContext => ({ env: c.env, db: c.var.db, plan: c.var.plan, userId: c.var.user.id, now: Date.now(), origin: new URL(c.req.url).origin });

const provider = z.enum(["fake", "plaid"]);

export const connectionRoutes = new Hono<AppEnv>()
  .get("/", async (c) =>
    c.json({ connections: await listConnections(c.var.db, c.var.plan), plaidLinks: await plaidItemCount(c.var.db, c.var.plan.householdId) }),
  )
  /** Which providers can link here: Plaid once its secrets are set, the Fake bank in development. */
  .get("/providers", (c) => c.json({ providers: availableProviders(c.env) }))
  /** Opens a link flow: Plaid Link, or the Fake bank's dialog. */
  .post("/link-session", valid("json", z.object({ provider })), async (c) => c.json(await startLink(context(c), c.req.valid("json").provider)))
  /** Update mode: sign in again, or add accounts the bank has added. */
  .post("/:connectionId/link-session", valid("json", z.object({ newAccounts: z.boolean().default(false) })), async (c) =>
    c.json(await startUpdateLink(context(c), c.req.param("connectionId"), c.req.valid("json").newAccounts)),
  )
  /** Update mode finished: back to ok, the bank's accounts read again, and a sync. */
  .post("/:connectionId/relinked", async (c) => c.json({ sync: await finishUpdateLink(context(c), c.req.param("connectionId"), syncWorkflow(c)) }))
  /** What the link flow handed back: stores the connection and lists its bank accounts. */
  .post(
    "/",
    valid(
      "json",
      z.object({
        provider,
        publicToken: z.string().min(1).max(500),
        institutionId: z.string().max(100).optional(),
        accountMasks: z.array(z.string().max(10)).max(50).optional(),
        linkSessionId: z.string().max(200).optional(),
      }),
    ),
    async (c) => {
      const { provider: name, ...result } = c.req.valid("json");
      return c.json(await completeLink(context(c), name, result), 201);
    },
  )
  .put("/accounts/:connectionAccountId/feeds", valid("json", z.object({ accountId: id, activeFrom: date })), async (c) =>
    c.json(await linkAccount(context(c), c.req.param("connectionAccountId"), c.req.valid("json"))),
  )
  .delete("/accounts/:connectionAccountId/feeds", valid("json", z.object({ activeTo: date })), async (c) => {
    await unlinkAccount(context(c), c.req.param("connectionAccountId"), c.req.valid("json").activeTo);
    return c.json({ unlinked: true });
  })
  /** "Stop syncing" (T3): kept, with its login, cursor and feeds; nothing syncs until Resume. */
  .post("/:connectionId/pause", async (c) => {
    await pauseConnection(context(c), c.req.param("connectionId"));
    return c.json({ paused: true });
  })
  .post("/:connectionId/resume", async (c) => c.json(await resumeConnection(context(c), c.req.param("connectionId"), syncWorkflow(c))))
  /** "Remove the link at Plaid" (T3): removed at the provider first, then its login deleted and its accounts unlinked. */
  .delete("/:connectionId", async (c) => {
    await removeConnection(context(c), c.req.param("connectionId"));
    return c.json({ removed: true });
  })
  /** "Sync now": within the request for the Fake bank, otherwise started in the background. */
  .post("/:connectionId/sync", async (c) => {
    const connection = await c.var.db.query.connections.findFirst({
      where: and(eq(s.connections.id, c.req.param("connectionId")), eq(s.connections.planId, c.var.plan.id)),
    });
    if (!connection) return apiError(c, 404, "connection_not_found", "This bank link isn't in the plan.");
    return c.json(await requestSync(context(c), connection.id, syncWorkflow(c), "sync_now"));
  });
