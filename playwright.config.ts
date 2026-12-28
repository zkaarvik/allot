import { defineConfig, devices } from "playwright/test";
import { ACCESS_URL, APP_URL, BUILT_URL, SERVERS_READY } from "./e2e/addresses";

// Playwright empties test-results as it starts, so a run beside another one breaks both.
if (!process.env.ALLOT_E2E_QUEUED)
  throw new Error(
    "Run the end-to-end tests with `npm run test:e2e`, e.g. `npm run test:e2e -- register.spec.ts`. It waits for any other run to finish.",
  );

/**
 * End-to-end tests (technical design §17): the app in Chrome against its Worker, each run on a new, empty
 * local database. They never touch the everyday dev data or a dev server that's already running.
 */
export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  globalSetup: "./e2e/seed.ts",
  // Every test stands alone, so CI's two machines get as many tests each, not as many files.
  fullyParallel: !!process.env.CI,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // The tests share one dev server, and each makes its own plan.
  // More than 2 in CI gains little: its machines have 4 cores, which the servers and the browsers share.
  workers: process.env.CI ? 2 : 3,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    // The installed Google Chrome, as for the component tests.
    channel: "chrome",
    baseURL: APP_URL,
    locale: "en-CA",
    trace: "retain-on-failure",
    // Playwright waits for whatever it clicks to stop moving, so without animations the tests take a quarter less time.
    contextOptions: { reducedMotion: "reduce" },
  },
  projects: [
    {
      name: "desktop",
      testIgnore: ["phone.spec.ts", "access.spec.ts", "built.spec.ts"],
      use: { viewport: { width: 1280, height: 900 } },
    },
    { name: "phone", testMatch: "phone.spec.ts", use: { ...devices["Pixel 7"], channel: "chrome" } },
    { name: "access", testMatch: "access.spec.ts", use: { baseURL: ACCESS_URL } },
    {
      name: "built",
      testMatch: "built.spec.ts",
      use: { baseURL: BUILT_URL, viewport: { width: 1280, height: 900 } },
    },
  ],
  webServer: {
    command: "node e2e/servers.ts",
    wait: { stdout: new RegExp(SERVERS_READY) },
    timeout: 120_000,
  },
});
