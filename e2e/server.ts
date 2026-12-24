/**
 * Serves Allot for the end-to-end tests: `node e2e/server.ts <mode>`. It starts from an empty database
 * in .cloudflare/e2e/<mode>, with the migrations applied.
 */
import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PORTS: Partial<Record<string, number>> = { test: 5181, access: 5182 };
const LOCAL_D1_ID = "00000000-0000-4000-8000-000000000000";

const mode = process.argv[2] ?? "";
const port = PORTS[mode];
if (!port) throw new Error(`Say which mode to serve: ${Object.keys(PORTS).join(" or ")}.`);

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const state = join(root, ".cloudflare", "e2e", mode);
rmSync(state, { recursive: true, force: true });

// Local whatever the shell has set: this must never reach the deployed database.
const env: NodeJS.ProcessEnv = { ...process.env, ALLOT_STATE: state, CI: "1" };
delete env["ALLOT_D1_DATABASE_ID"];
const bin = (name: string) => join(root, "node_modules", ".bin", name);

const migrated = spawnSync(bin("cf"), ["d1", "migrations", "apply", LOCAL_D1_ID, "--local", "--persist-to", state], {
  cwd: root,
  env,
  stdio: "inherit",
});
if (migrated.status !== 0) process.exit(migrated.status ?? 1);

const vite = spawn(bin("vite"), ["--mode", mode, "--port", String(port), "--strictPort", "--bypass-lock"], {
  cwd: root,
  env,
  stdio: "inherit",
});
vite.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => vite.kill(signal));
