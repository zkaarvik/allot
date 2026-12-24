import { request } from "playwright/test";
import { APP_URL, BUILT_URL } from "./addresses";

/** Adds the made-up household once, before any test: its people are who the tests sign in as. */
export default async function seed() {
  for (const baseURL of process.env.ALLOT_E2E_SKIP_BUILT ? [APP_URL] : [APP_URL, BUILT_URL]) {
    const api = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL } });
    const response = await api.post("/api/dev/seed");
    if (!response.ok())
      throw new Error(`Seeding the test database failed: ${response.status()} ${await response.text()}`);
    await api.dispose();
  }
}
