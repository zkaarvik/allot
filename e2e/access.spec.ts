/** Allot as it's deployed: nothing without Cloudflare Access, whoever gets past it. */
import { expect, test } from "playwright/test";

for (const path of ["/api/me", "/api/plans/01JDEVPLANSAM0000000000000/accounts", "/api/sharing"]) {
  test(`${path} refuses a request without Access`, async ({ request }) => {
    const none = await request.get(path);
    expect(none.status()).toBe(403);
    expect(await none.json()).toMatchObject({ error: { code: "access_denied" } });
    const madeUp = await request.get(path, {
      headers: { "Cf-Access-Jwt-Assertion": "not.a.token", Cookie: "allot_dev_user=01JDEVUSERSAM0000000000000" },
    });
    expect(madeUp.status()).toBe(403);
  });
}

test("changes are refused without Access", async ({ request, baseURL }) => {
  const response = await request.post("/api/plans", {
    data: { name: "Mine", personName: "Me", currency: "CAD" },
    headers: { Origin: baseURL! },
  });
  expect(response.status()).toBe(403);
});

test("the development routes don't exist", async ({ request }) => {
  expect((await request.get("/api/dev/users")).status()).toBe(404);
  expect((await request.post("/api/dev/seed")).status()).toBe(404);
});

test("the app says why it can't open", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("The request has no Cloudflare Access token.")).toBeVisible();
});
