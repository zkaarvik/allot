/**
 * Serves Allot as a new install, for trying setup: `npm run dev:fresh`. Each run starts from an empty
 * database in .cloudflare/fresh. The everyday dev data and its server aren't touched.
 */
import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = 5183;
const LOCAL_D1_ID = "00000000-0000-4000-8000-000000000000";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const state = join(root, ".cloudflare", "fresh");
rmSync(state, { recursive: true, force: true });

// Local whatever the shell has set: this must never reach the deployed database.
const env: NodeJS.ProcessEnv = { ...process.env, ALLOT_STATE: state };
delete env["ALLOT_D1_DATABASE_ID"];
const bin = (name: string) => join(root, "node_modules", ".bin", name);

const migrated = spawnSync(bin("cf"), ["d1", "migrations", "apply", LOCAL_D1_ID, "--local", "--persist-to", state], {
  cwd: root,
  env: { ...env, CI: "1" },
  stdio: "inherit",
});
if (migrated.status !== 0) process.exit(migrated.status ?? 1);

const vite = spawn(bin("vite"), ["--port", String(PORT), "--strictPort", "--bypass-lock"], {
  cwd: root,
  env,
  stdio: "inherit",
});
vite.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => vite.kill(signal));
