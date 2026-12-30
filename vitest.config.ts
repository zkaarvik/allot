import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { generateIdentity, identityToRecipient } from "age-encryption";
import { configDefaults, defineConfig } from "vitest/config";

// What backups are encrypted to in the tests, new for each run.
const backupPrivateKey = await generateIdentity();
const backupPublicKey = await identityToRecipient(backupPrivateKey);

export default defineConfig({
  test: {
    projects: [
      {
        // Pure code (domain logic, client helpers): plain Node, fast.
        test: {
          name: "unit",
          include: ["src/domain/**/*.test.ts", "src/client/**/*.test.ts", "scripts/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        // Components that need a real browser: real focus, keys and pointer, sent by Playwright through
        // the installed Google Chrome (no browser download). Files end in .browser.test.tsx.
        plugins: [
          react(),
          tailwindcss(),
          // The app's service worker comes from a plugin only builds need (vite.config.ts). Here nothing registers one.
          {
            name: "allot-no-service-worker",
            resolveId: (id) => (id === "virtual:pwa-register" ? "\0no-service-worker" : undefined),
            load: (id) =>
              id === "\0no-service-worker" ? "export const registerSW = () => async () => {};" : undefined,
          },
        ],
        // What the screens' tests bring. Found only once a test runs, they would have it load again halfway.
        optimizeDeps: {
          include: [
            "@tanstack/query-async-storage-persister",
            "@tanstack/query-persist-client-core",
            "@tanstack/react-virtual",
            "idb-keyval",
            "react-dom/client",
            "recharts",
            "ulid",
          ],
        },
        test: {
          name: "browser",
          include: ["src/client/**/*.browser.test.tsx"],
          // As long as an element is waited for on CI's slower machines, rather than a second.
          expect: { poll: { timeout: 5000 } },
          browser: {
            enabled: true,
            headless: true,
            provider: playwright({ launchOptions: { channel: "chrome" } }),
            instances: [{ browser: "chromium" }],
          },
        },
      },
      {
        // The API Worker, inside workerd with a real local D1 (technical design §17).
        plugins: [
          cloudflareTest(async () => ({
            config: "./cloudflare.config.ts",
            miniflare: {
              bindings: {
                TEST_MIGRATIONS: await readD1Migrations("./migrations"),
                BACKUP_PUBLIC_KEY: backupPublicKey,
                TEST_BACKUP_PRIVATE_KEY: backupPrivateKey,
                // Only for `npm run plaid:sandbox` (scripts/plaid-sandbox.ts): Plaid's Sandbox keys from
                // .dev.vars, for the scenarios against the real Sandbox. Every other run has none.
                ...(process.env["PLAID_SANDBOX_RUN"] === "1"
                  ? {
                      PLAID_CLIENT_ID: process.env["PLAID_CLIENT_ID"] ?? "",
                      PLAID_SECRET: process.env["PLAID_SECRET"] ?? "",
                      PLAID_SANDBOX_RUN: "1",
                    }
                  : {}),
              },
            },
          })),
        ],
        test: {
          name: "worker",
          include: ["src/worker/**/*.test.ts"],
          // As long as the browser's tests have. The biggest take several of the usual 5 seconds on CI's slower machines.
          testTimeout: 15_000,
          // The import of the real plans in private/ runs only with `npm run ynab:check`.
          exclude: [
            ...configDefaults.exclude,
            ...(process.env["YNAB_CHECK"] === "1" ? [] : ["src/worker/routes/importYnab.real.test.ts"]),
          ],
          setupFiles: ["./src/worker/test/applyMigrations.ts"],
        },
      },
    ],
  },
});
