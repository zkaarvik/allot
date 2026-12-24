import { request } from "playwright/test";
import { APP_URL } from "./addresses";

/** Adds the made-up household once, before any test: its people are who the tests sign in as. */
export default async function seed() {
  const api = await request.newContext({ baseURL: APP_URL, extraHTTPHeaders: { Origin: APP_URL } });
  const response = await api.post("/api/dev/seed");
  if (!response.ok())
    throw new Error(`Seeding the test database failed: ${response.status()} ${await response.text()}`);
  await api.dispose();
}
