/** The API as a signed-in dev user sees it, on the test run's own local D1. */
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { testClient } from "hono/testing";
import * as s from "../../db/schema";
import { createApp } from "../app";
import { DEV_SEED } from "../devSeed";
import { DEV_USER_COOKIE } from "../middleware";

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const db = drizzle(env.DB, { schema: s });
export const app = createApp();
export const developmentEnv: Env = { ...env, ENVIRONMENT: "development" };
export const sam = DEV_SEED.users[0];

/**
 * The API as Sam sees it, typed from the routes. `parseResponse` (hono/client) gives the answer of a request
 * that should work, and throws when it's refused.
 */
export const { api } = testClient(app, developmentEnv, undefined, { headers: { Cookie: `${DEV_USER_COOKIE}=${sam.id}` } });

/** Sends a request as Sam, unless told otherwise. */
export async function apiRequest(method: string, path: string, body?: unknown, options: { user?: { id: string }; headers?: Record<string, string> } = {}) {
  const { user = sam, headers = {} } = options;
  return app.request(
    path,
    {
      method,
      headers: { Cookie: `${DEV_USER_COOKIE}=${user.id}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    developmentEnv,
  );
}

/** The same, answering the status and the JSON. */
export async function apiCall(...request: Parameters<typeof apiRequest>) {
  const res = await apiRequest(...request);
  return { status: res.status, body: await res.json<Json>() };
}
