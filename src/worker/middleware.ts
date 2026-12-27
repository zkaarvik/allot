import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { JWTVerifyGetKey } from "jose";
import * as schema from "../db/schema";
import type { AppEnv } from "./env";
import { apiError } from "./errors";
import { AccessError, accessConfig, isDevelopment, verifyAccessToken } from "./identity";

export const DEV_USER_COOKIE = "allot_dev_user";
/** An email chosen in the dev picker instead of a user, to try Allot as someone new. */
export const DEV_EMAIL_COOKIE = "allot_dev_email";

/** Gives every route a Drizzle client for D1. */
export const withDb = createMiddleware<AppEnv>(async (c, next) => {
  c.set("db", drizzle(c.env.DB, { schema }));
  await next();
});

/**
 * Works out who is making the request and sets `c.var.email`, whether or not Allot has a user with it.
 * - Production: verifies the Cloudflare Access token. Missing Access settings refuse every request.
 * - Development: uses the person chosen in the dev picker (a cookie). Refused outside development.
 * `keys` replaces Access's public keys in tests.
 */
export function verifyEmail(keys?: JWTVerifyGetKey) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (isDevelopment(c.env)) {
      const userId = getCookie(c, DEV_USER_COOKIE);
      const newEmail = getCookie(c, DEV_EMAIL_COOKIE);
      if (newEmail) {
        c.set("email", newEmail);
        return next();
      }
      if (!userId) return apiError(c, 401, "dev_user_not_chosen", "Choose who you are in the dev picker.");
      const user = await c.var.db.query.users.findFirst({ where: eq(schema.users.id, userId) });
      if (!user) return apiError(c, 401, "dev_user_not_found", "The user chosen in the dev picker doesn't exist.");
      c.set("email", user.email);
      c.set("user", user);
      return next();
    }

    const config = accessConfig(c.env);
    if (!config) {
      return apiError(c, 500, "access_not_configured", "Cloudflare Access isn't configured for this deployment.");
    }
    try {
      c.set("email", await verifyAccessToken(c.req.header("Cf-Access-Jwt-Assertion"), config, keys));
    } catch (err) {
      if (err instanceof AccessError) return apiError(c, 403, "access_denied", err.message);
      throw err;
    }
    return next();
  });
}

/** The answer to an email that's new to Allot, which has to be set up first. */
export const unknownUser = (c: Context<AppEnv>) =>
  apiError(c, 403, "unknown_user", "This email is new to Allot. Open Allot's home page to set up your plan.");

/** Finds the user with the verified email and sets `c.var.user`, unless `planScope` or the dev picker has already. */
export const identify = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.var.user) {
    const user = await c.var.db.query.users.findFirst({ where: eq(schema.users.email, c.var.email) });
    if (!user) return unknownUser(c);
    c.set("user", user);
  }
  return next();
});
