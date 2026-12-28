import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import type { AppEnv } from "./env";
import { apiError } from "./errors";
import { isDailyLimit, nextUtcDay } from "./dailyLimit";
import { identify, verifyEmail, withDb } from "./middleware";
import { backupRoutes } from "./routes/backups";
import { devRoutes } from "./routes/dev";
import { meRoutes } from "./routes/me";
import { planRoutes } from "./routes/plan";
import { setupRoutes } from "./routes/setup";
import { planScope } from "./routes/shared";
import { sharingRoutes } from "./routes/sharing";
import { webhookRoutes } from "./routes/webhooks";
import { ownSiteOnly } from "./sameSite";
import { ProviderError } from "./providers/types";
import { ServiceError } from "./services/errors";

/**
 * Builds the API. `accessKeys` replaces Cloudflare Access's public keys in tests.
 * Routes are chained so Hono's typed client sees every route (technical design §8).
 */
export function createApp(options: { accessKeys?: JWTVerifyGetKey } = {}) {
  // Someone new has an email but no user yet, so setting up needs only the first check.
  const setup = new Hono<AppEnv>().use(verifyEmail(options.accessKeys)).route("/", setupRoutes);
  const signedIn = new Hono<AppEnv>()
    .use(verifyEmail(options.accessKeys))
    // Reads the user along with the plan, so it comes before `identify`.
    .use("/plans/:planId/*", planScope)
    .use("/sharing/plans/:planId/*", planScope)
    .use(identify)
    .route("/me", meRoutes)
    .route("/plans", planRoutes)
    .route("/backups", backupRoutes)
    .route("/sharing", sharingRoutes);

  return (
    new Hono<AppEnv>()
      .basePath("/api")
      .use(withDb)
      // Browsers would otherwise keep copies of the budget that Allot can't remove (Settings, Data on this device).
      .use(async (c, next) => {
        await next();
        c.header("Cache-Control", "no-store");
      })
      .use(ownSiteOnly)
      .route("/dev", devRoutes)
      // Where the app sends someone whose Cloudflare Access sign-in has expired: the service worker never
      // answers for /api, so Access asks them to sign in, and this sends them back to their screen.
      .get("/sign-in", (c) => c.redirect(ownPath(c.req.query("to"), c.req.url), 302))
      // Verified by the provider, not by sign-in.
      .route("/webhooks", webhookRoutes)
      .route("/setup", setup)
      .route("/", signedIn)
      .notFound((c) => apiError(c, 404, "not_found", "There's nothing at this address."))
      .onError((err, c) => {
        if (err instanceof ServiceError) return apiError(c, err.status, err.code, err.message, err.details);
        // A bank provider refused or failed (Plaid's own message, like a redirect address it doesn't allow).
        if (err instanceof ProviderError) {
          console.error("Provider error", { kind: err.kind, detail: err.detail, message: err.message });
          return apiError(
            c,
            err.kind === "rate_limited" || err.kind === "unavailable" ? 503 : 502,
            `provider_${err.kind}`,
            err.message,
          );
        }
        if (isDailyLimit(err)) {
          return apiError(
            c,
            503,
            "daily_limit",
            "Allot has used up Cloudflare's daily limit for its database. It works again after midnight UTC.",
            { resumesAt: nextUtcDay(Date.now()) },
          );
        }
        console.error("Unhandled API error", err);
        return apiError(c, 500, "internal_error", "Allot couldn't complete the request. Try again in a moment.");
      })
  );
}

/** A path on this site, or the home page: never an address somewhere else. */
function ownPath(to: string | undefined, base: string): string {
  const { origin } = new URL(base);
  const target = URL.canParse(to ?? "/", origin) ? new URL(to ?? "/", origin) : null;
  if (!target || target.origin !== origin || target.pathname.startsWith("//") || target.pathname.startsWith("/api/"))
    return "/";
  return target.pathname + target.search;
}

export type AppType = ReturnType<typeof createApp>;
