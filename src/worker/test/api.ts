/** The API as a signed-in dev user sees it, on the test run's own local D1. */
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { testClient } from "hono/testing";
import * as s from "../../db/schema";
import type { UploadRequest } from "../../domain/ynab/batches";
import { createApp } from "../app";
import { DEV_SEED } from "../devSeed";
import { DEV_USER_COOKIE } from "../middleware";

export const db = drizzle(env.DB, { schema: s });
export const app = createApp();
export const developmentEnv: Env = { ...env, ENVIRONMENT: "development" };
export const sam = DEV_SEED.users[0];

/**
 * The API as a user sees it, typed from the routes. `parseResponse` (hono/client) gives the answer of a request
 * that should work, and throws when it's refused.
 */
export const apiAs = (user: { id: string }) =>
  testClient(app, developmentEnv, undefined, { headers: { Cookie: `${DEV_USER_COOKIE}=${user.id}` } }).api;

/** The API as Sam sees it. */
export const api = apiAs(sam);
export const planApi = api.plans[":planId"];

const ynabImport = planApi.import.ynab;

/** Sends one request of a YNAB import (`uploadRequests`). */
export function sendUploadRequest(
  planId: string,
  uploadId: string,
  position: number,
  request: Pick<UploadRequest, "path" | "body">,
) {
  // Each path's body is built for that path's input, and they all answer alike; the Worker checks it.
  return ynabImport[request.path as "transactions"].$post({
    param: { planId },
    query: { upload: uploadId, position: String(position) },
    json: request.body as never,
  });
}
