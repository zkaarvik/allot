import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import { createApp } from "./app";
import { DEV_SEED, seedDevData } from "./devSeed";
import { makeAccess, TEST_ACCESS } from "./test/accessKeys";

const db = drizzle(env.DB, { schema });
const production = {
  ...env,
  ENVIRONMENT: "production",
  ACCESS_TEAM_DOMAIN: TEST_ACCESS.teamDomain,
  ACCESS_AUD: TEST_ACCESS.audience,
};
const HERE = "https://allot.test";

describe("changes from other websites", async () => {
  const access = await makeAccess();
  const app = createApp({ accessKeys: access.keys });
  beforeEach(() => seedDevData(db));

  /** Signed in, as a browser is wherever the request came from. This one needs no body, so no page needs permission to send it. */
  async function send(
    headers: Record<string, string>,
    method = "POST",
    path = `/api/plans/${DEV_SEED.plans[0].id}/scheduled/due`,
  ) {
    const token = await access.token({ email: DEV_SEED.users[0].email });
    const res = await app.request(
      `${HERE}${path}`,
      { method, headers: { "Cf-Access-Jwt-Assertion": token, ...headers } },
      production,
    );
    return { status: res.status, code: (await res.json<{ error?: { code: string } }>()).error?.code };
  }

  it.each([
    ["another site", { "Sec-Fetch-Site": "cross-site", Origin: "https://example.com" }],
    ["another address under the same domain", { "Sec-Fetch-Site": "same-site", Origin: "https://blog.allot.test" }],
    ["a browser that only sends Origin", { Origin: "https://example.com" }],
    ["a page that hides its address", { Origin: "null" }],
    ["the same name without https", { Origin: "http://allot.test" }],
  ])("are refused from %s", async (_from, headers) => {
    expect(await send(headers)).toEqual({ status: 403, code: "other_site" });
  });

  it("are taken from Allot itself, and from what isn't a browser", async () => {
    expect((await send({ "Sec-Fetch-Site": "same-origin", Origin: HERE })).status).toBe(200);
    expect((await send({})).status).toBe(200);
  });

  it("don't stop reading, such as opening Allot from a link", async () => {
    expect((await send({ "Sec-Fetch-Site": "cross-site" }, "GET", "/api/me")).status).toBe(200);
  });
});
