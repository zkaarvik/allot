import { zValidator } from "@hono/zod-validator";
import { and, asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { connections, users } from "../../db/schema";
import { addDays } from "../../domain/dates";
import type { AppEnv } from "../env";
import { apiError } from "../errors";
import { isDevelopment } from "../identity";
import { DEV_EMAIL_COOKIE, DEV_USER_COOKIE } from "../middleware";
import { resetDevBudgets, seedDevBudgets } from "../devBudget";
import { seedDevData } from "../devSeed";
import {
  type FakeSwitch,
  fakeSwitches,
  fakeSwitchesFor,
  fakeToday,
  setFakeSwitch,
  setFakeToday,
} from "../providers/fake/state";
import { PlaidApiError, createPlaidClient, plaidSettings, plaidUrls, toProviderError } from "../providers/plaid/client";
import {
  SANDBOX_USERS,
  SANDBOX_WEBHOOK_CODES,
  fireWebhook,
  resetLogin,
  sandboxPublicToken,
} from "../providers/plaid/sandbox";
import { completeLink, syncConnection } from "../services/connections";
import { decryptToken } from "../crypto";
import { plans } from "../../db/schema";

/** Every /api/dev route answers 404 outside development. */
const developmentOnly = createMiddleware<AppEnv>(async (c, next) => {
  if (!isDevelopment(c.env)) return apiError(c, 404, "not_found", "There's nothing at this address.");
  await next();
});

/** The dev picker: choose which user you are, since there's no Cloudflare Access locally. */
export const devRoutes = new Hono<AppEnv>()
  .use(developmentOnly)
  .get("/users", async (c) => {
    const all = await c.var.db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .orderBy(asc(users.name));
    return c.json({ users: all });
  })
  .post("/sign-in", zValidator("json", z.object({ userId: z.string().min(1) })), async (c) => {
    const { userId } = c.req.valid("json");
    const user = await c.var.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) return apiError(c, 404, "user_not_found", "There's no user with that ID.");
    setCookie(c, DEV_USER_COOKIE, user.id, { path: "/", httpOnly: true, sameSite: "Lax" });
    deleteCookie(c, DEV_EMAIL_COOKIE, { path: "/" });
    return c.json({ userId: user.id });
  })
  /** Arrives as someone Cloudflare Access let in, whose email may be new to Allot. */
  .post("/arrive", zValidator("json", z.object({ email: z.email().toLowerCase() })), (c) => {
    const { email } = c.req.valid("json");
    setCookie(c, DEV_EMAIL_COOKIE, email, { path: "/", httpOnly: true, sameSite: "Lax" });
    deleteCookie(c, DEV_USER_COOKIE, { path: "/" });
    return c.json({ email });
  })
  .post("/seed", async (c) => {
    await seedDevData(c.var.db);
    await seedDevBudgets(c.var.db);
    return c.json({ seeded: true });
  })
  .post("/reset-budgets", async (c) => {
    await resetDevBudgets(c.var.db);
    await seedDevBudgets(c.var.db);
    return c.json({ reset: true });
  })
  // The Fake bank's controls (technical design §9.5).
  .get("/fake", async (c) => {
    const today = await fakeToday(c.env.DB, Date.now());
    const links = await c.var.db.query.connections.findMany({ where: eq(connections.provider, "fake") });
    const withSwitches = await Promise.all(
      links.map(async (l) => ({
        connectionId: l.id,
        planId: l.planId,
        institutionName: l.institutionName,
        status: l.status,
        switches: [...(await fakeSwitchesFor(c.env.DB, l.providerItemId))],
      })),
    );
    return c.json({ today, links: withSwitches });
  })
  /** Moves the Fake bank's clock forward (or to a date, or back to today), then syncs every Fake link if asked. */
  .post(
    "/fake/clock",
    zValidator(
      "json",
      z.object({
        days: z.number().int().min(1).max(366).optional(),
        date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .optional(),
        sync: z.boolean().default(true),
      }),
    ),
    async (c) => {
      const input = c.req.valid("json");
      const now = Date.now();
      const today = await fakeToday(c.env.DB, now);
      const next = input.date !== undefined ? input.date : input.days ? addDays(today, input.days) : today;
      await setFakeToday(c.env.DB, next);
      const synced = [];
      if (input.sync) {
        const links = await c.var.db.query.connections.findMany({
          where: and(eq(connections.provider, "fake"), eq(connections.status, "ok")),
        });
        for (const link of links) {
          synced.push({
            connectionId: link.id,
            ...(await syncConnection({ env: c.env, db: c.var.db, userId: null, now }, link.id)),
          });
        }
      }
      return c.json({ today: await fakeToday(c.env.DB, now), synced });
    },
  )
  /** Breaks a Fake link's login, takes its bank down, revokes it or adds accounts, or puts it back. */
  .post(
    "/fake/switches",
    zValidator(
      "json",
      z.object({
        connectionId: z.string().min(1),
        name: z.enum(fakeSwitches as [FakeSwitch, ...FakeSwitch[]]),
        on: z.boolean(),
      }),
    ),
    async (c) => {
      const { connectionId, name, on } = c.req.valid("json");
      const link = await c.var.db.query.connections.findFirst({
        where: and(eq(connections.id, connectionId), eq(connections.provider, "fake")),
      });
      if (!link) return apiError(c, 404, "connection_not_found", "There's no Fake bank link with that ID.");
      await setFakeSwitch(c.env.DB, link.providerItemId, name, on);
      // Putting a switch back lets the link sync again; the next sync sets its status.
      if (!on && link.status !== "ok")
        await c.var.db.update(connections).set({ status: "ok", statusDetail: null }).where(eq(connections.id, link.id));
      return c.json({ switches: [...(await fakeSwitchesFor(c.env.DB, link.providerItemId))] });
    },
  )
  // Plaid Sandbox (technical design §9.4): link without Plaid Link's window, and cause the error cases.
  /** Links a Sandbox bank to a plan, as Plaid Link would, and answers as linking does. */
  .post(
    "/plaid/link",
    zValidator(
      "json",
      z.object({
        planId: z.string().min(1),
        institutionId: z.string().default("ins_109508"),
        user: z.enum(SANDBOX_USERS).default("user_transactions_dynamic"),
        /** "error_<CODE>" makes Plaid's Sandbox fail the link with that error. */
        password: z
          .string()
          .regex(/^(pass_good|error_[A-Z_]+)$/)
          .default("pass_good"),
        /** The https address of `npm run plaid:tunnel`, so Plaid's webhooks for this link reach the dev server. */
        webhookBase: z.string().url().startsWith("https://").optional(),
      }),
    ),
    async (c) => {
      const settings = plaidSettings(c.env);
      if (!settings || settings.environment !== "sandbox")
        return apiError(c, 404, "plaid_sandbox_unavailable", "Plaid's Sandbox keys aren't set.");
      const { planId, institutionId, user, password, webhookBase } = c.req.valid("json");
      const plan = await c.var.db.query.plans.findFirst({ where: eq(plans.id, planId) });
      if (!plan) return apiError(c, 404, "plan_not_found", "There's no plan with that ID.");
      const client = createPlaidClient(settings);
      let publicToken: string;
      try {
        publicToken = await sandboxPublicToken(client, {
          institutionId,
          user,
          password,
          webhookUrl: plaidUrls(new URL(webhookBase ?? c.req.url).origin).webhookUrl,
        });
      } catch (err) {
        // Plaid's error in Allot's terms, as linking through Plaid Link would give it.
        throw err instanceof PlaidApiError ? toProviderError(err) : err;
      }
      const userId = getCookie(c, DEV_USER_COOKIE) ?? null;
      return c.json(
        await completeLink({ env: c.env, db: c.var.db, plan, userId, now: Date.now() }, "plaid", {
          publicToken,
          institutionId,
        }),
        201,
      );
    },
  )
  /** Forces a Sandbox link's login to need signing in again, or asks Plaid to send one of its webhooks. */
  .post(
    "/plaid/break",
    zValidator(
      "json",
      z.object({ connectionId: z.string().min(1), what: z.enum(["reset_login", ...SANDBOX_WEBHOOK_CODES]) }),
    ),
    async (c) => {
      const settings = plaidSettings(c.env);
      if (!settings || settings.environment !== "sandbox")
        return apiError(c, 404, "plaid_sandbox_unavailable", "Plaid's Sandbox keys aren't set.");
      const { connectionId, what } = c.req.valid("json");
      const link = await c.var.db.query.connections.findFirst({
        where: and(eq(connections.id, connectionId), eq(connections.provider, "plaid")),
      });
      if (!link?.accessTokenEnc) return apiError(c, 404, "connection_not_found", "There's no Plaid link with that ID.");
      const client = createPlaidClient(settings);
      const accessToken = await decryptToken(c.env, link.id, link.accessTokenEnc);
      try {
        if (what === "reset_login") await resetLogin(client, accessToken);
        else await fireWebhook(client, accessToken, what);
      } catch (err) {
        // Plaid's refusal in Allot's terms (its code and message), not a bare 500.
        throw err instanceof PlaidApiError ? toProviderError(err) : err;
      }
      return c.json({ done: what });
    },
  );
