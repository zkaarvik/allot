/**
 * Serves Allot from an empty database, made again at each start. The everyday dev data and its server aren't touched.
 * - `npm run dev:fresh` is a new install, for trying setup.
 * - `npm run dev:sample` has the made-up budgets already in it, and needs no .dev.vars: for looking at a change
 *   in a new clone or worktree.
 */
import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const sample = process.argv.includes("--sample");
const port = sample ? 5190 : 5183;
const LOCAL_D1_ID = "00000000-0000-4000-8000-000000000000";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const state = join(root, ".cloudflare", sample ? "sample" : "fresh");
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

// Vite's "test" mode is development with the settings in .dev.vars.test, which are in the repo.
const mode = sample ? ["--mode", "test"] : [];
const vite = spawn(bin("vite"), [...mode, "--port", String(port), "--strictPort", "--bypass-lock"], {
  cwd: root,
  env,
  stdio: "inherit",
});
vite.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => vite.kill(signal));

if (sample) {
  const url = `http://localhost:${port}`;
  if (await addBudgets(url)) console.log(`\nReady, with made-up budgets: ${url}\n`);
  else {
    console.error("The made-up budgets couldn't be added.");
    vite.kill();
    process.exitCode = 1;
  }
}

/** Adds them as soon as the server answers. */
async function addBudgets(url: string): Promise<boolean> {
  const giveUpAt = Date.now() + 120_000;
  while (Date.now() < giveUpAt && vite.exitCode === null) {
    const answer = await fetch(`${url}/api/dev/seed`, { method: "POST", headers: { Origin: url } }).catch(() => null);
    if (answer) return answer.ok;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}
