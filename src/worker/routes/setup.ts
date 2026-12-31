import { Hono } from "hono";
import { z } from "zod";
import { NAME_MAX } from "../../domain/limits";
import type { AppEnv } from "../env";
import { setUp, setupView } from "../services/setup";
import { currency, id, valid } from "./shared";

const name = z.string().trim().min(1).max(NAME_MAX);

/** For someone Cloudflare Access let in whose email is new to Allot: only `c.var.email` is known here. */
export const setupRoutes = new Hono<AppEnv>()
  .get("/", async (c) => c.json(await setupView(c.var.db, c.var.email)))
  .post(
    "/",
    valid(
      "json",
      z.object({
        name,
        plan: z.union([z.object({ id }), z.object({ name, currency })]),
        household: z.object({ bankCountry: z.string().length(2), timeZone: z.string().min(1).max(100) }),
      }),
    ),
    async (c) => c.json(await setUp(c.var.db, c.var.email, c.req.valid("json")), 201),
  );
