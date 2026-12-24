#!/usr/bin/env node
/**
 * Runs the Plaid Sandbox scenarios (technical design §9.4, M4's "every Sandbox scenario passes") against
 * Plaid's real Sandbox: `npm run plaid:sandbox`. The keys come from .dev.vars (Sandbox keys only) and
 * are handed to the test Worker without being printed. Each run makes a few new Sandbox Items and
 * removes them at the end. Everything else runs in a throwaway local database, so no plan is touched.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

let vars: string;
try {
  vars = readFileSync(".dev.vars", "utf8");
} catch {
  console.error("No .dev.vars: copy .dev.vars.example and add Plaid's Sandbox keys.");
  process.exit(1);
}
const value = (name: string) => vars.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1]?.trim() ?? "";
const clientId = value("PLAID_CLIENT_ID");
const secret = value("PLAID_SECRET");
if (!clientId || !secret || clientId === "none" || secret === "none") {
  console.error("PLAID_CLIENT_ID and PLAID_SECRET aren't set in .dev.vars.");
  process.exit(1);
}

const result = spawnSync(
  "npx",
  [
    "vitest",
    "run",
    "--project",
    "worker",
    "src/worker/providers/plaid/sandbox.scenarios.test.ts",
    ...process.argv.slice(2),
  ],
  {
    stdio: "inherit",
    env: { ...process.env, PLAID_SANDBOX_RUN: "1", PLAID_CLIENT_ID: clientId, PLAID_SECRET: secret },
  },
);
process.exit(result.status ?? 1);
