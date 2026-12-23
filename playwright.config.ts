import { defineConfig, devices } from "playwright/test";
import { ACCESS_URL, APP_URL } from "./e2e/addresses";

// Playwright empties test-results as it starts, so a run beside another one breaks both.
if (!process.env.ALLOT_E2E_QUEUED) throw new Error("Run the end-to-end tests with `npm run test:e2e`, e.g. `npm run test:e2e -- register.spec.ts`. It waits for any other run to finish.");

/**
 * End-to-end tests (technical design §17): the app in Chrome against its Worker, each run on a new, empty
 * local database. They never touch the everyday dev data or a dev server that's already running.
 */
export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  globalSetup: "./e2e/seed.ts",
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // The tests share one dev server, and each makes its own plan.
  workers: process.env.CI ? 1 : 3,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    // The installed Google Chrome, as for the component tests.
    channel: "chrome",
    baseURL: APP_URL,
    locale: "en-CA",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", testMatch: ["approving.spec.ts", "assigning.spec.ts", "backups.spec.ts", "columns.spec.ts", "import-ynab.spec.ts", "register.spec.ts", "reports.spec.ts", "searching.spec.ts", "settings.spec.ts", "settling.spec.ts", "setup.spec.ts", "switching.spec.ts"], use: { viewport: { width: 1280, height: 900 } } },
    { name: "phone", testMatch: "phone.spec.ts", use: { ...devices["Pixel 7"], channel: "chrome" } },
    { name: "access", testMatch: "access.spec.ts", use: { baseURL: ACCESS_URL } },
  ],
  webServer: [
    // Vite's "test" mode: the dev picker, with the settings in .dev.vars.test.
    { command: "node e2e/server.mjs test", url: `${APP_URL}/api/dev/users`, reuseExistingServer: false, timeout: 120_000 },
    // Any other mode runs as production does, so requests need Cloudflare Access (.dev.vars.access).
    // Its log is left out: every refusal the tests cause is written there.
    { command: "node e2e/server.mjs access", url: ACCESS_URL, reuseExistingServer: false, timeout: 120_000, stderr: "ignore" },
  ],
});
