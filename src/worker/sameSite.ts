import { createMiddleware } from "hono/factory";
import type { AppEnv } from "./env";
import { apiError } from "./errors";

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Refuses a change another website sent through the browser of someone who's signed in (technical design §15).
 * The browser says where a request came from, and a page can't alter that. What isn't a browser, such as
 * Plaid's webhooks, says nothing and is let through: it has nobody's sign-in to borrow.
 */
export const ownSiteOnly = createMiddleware<AppEnv>(async (c, next) => {
  if (!READS.has(c.req.method)) {
    const site = c.req.header("Sec-Fetch-Site");
    const origin = c.req.header("Origin");
    const elsewhere =
      (site !== undefined && site !== "same-origin") || (origin !== undefined && origin !== new URL(c.req.url).origin);
    if (elsewhere) return apiError(c, 403, "other_site", "Allot only takes changes made in Allot itself.");
  }
  await next();
});
