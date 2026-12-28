/**
 * Serves Allot for the end-to-end tests: `node e2e/server.ts <mode>`. It starts from an empty database
 * in .cloudflare/e2e/<mode>, with the migrations applied. "test" and "access" are Vite's modes for its dev server.
 * "built" is the "test" mode's build: the scripts, headers and service worker that a deploy has.
 */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PORTS: Partial<Record<string, number>> = { test: 5181, access: 5182, built: 5185 };
const LOCAL_D1_ID = "00000000-0000-4000-8000-000000000000";

const mode = process.argv[2] ?? "";
const port = PORTS[mode];
if (!port) throw new Error(`Say which mode to serve: ${Object.keys(PORTS).join(" or ")}.`);

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const state = join(root, ".cloudflare", "e2e", mode);
rmSync(state, { recursive: true, force: true });

// Local whatever the shell has set: this must never reach the deployed database.
const env: NodeJS.ProcessEnv = { ...process.env, ALLOT_STATE: state, ALLOT_E2E: "1", CI: "1" };
delete env["ALLOT_D1_DATABASE_ID"];
const bin = (name: string) => join(root, "node_modules", ".bin", name);

const migrated = spawnSync(bin("cf"), ["d1", "migrations", "apply", LOCAL_D1_ID, "--local", "--persist-to", state], {
  cwd: root,
  env,
  stdio: "inherit",
});
if (migrated.status !== 0) process.exit(migrated.status ?? 1);

/** What the build reads. */
const SOURCES = [
  ".dev.vars.test",
  ".gitignore",
  "cloudflare.config.ts",
  "index.html",
  "package.json",
  "public",
  "scripts",
  "src",
  "tsconfig.app.json",
  "tsconfig.base.json",
  "tsconfig.json",
  "tsconfig.node.json",
  "tsconfig.worker.json",
  "vite.config.ts",
];

/**
 * Builds a copy of the project, and says where it is. A build always goes in the project's .cloudflare/output,
 * which `npm run deploy` publishes from, and this one lets anyone sign in: it must never be there.
 */
function buildCopy(): string {
  const copy = join(tmpdir(), "allot-e2e-built");
  rmSync(copy, { recursive: true, force: true });
  mkdirSync(copy);
  for (const source of SOURCES) cpSync(join(root, source), join(copy, source), { recursive: true });
  symlinkSync(join(root, "node_modules"), join(copy, "node_modules"));
  const built = spawnSync(bin("vite"), ["build", "--mode", "test", "--logLevel", "warn"], {
    cwd: copy,
    env,
    stdio: "inherit",
  });
  if (built.status !== 0) process.exit(built.status ?? 1);
  return copy;
}

const [command, cwd] = mode === "built" ? [["preview", "--mode", "test"], buildCopy()] : [["--mode", mode], root];
const vite = spawn(bin("vite"), [...command, "--port", String(port), "--strictPort", "--bypass-lock"], {
  cwd,
  env,
  stdio: "inherit",
});
vite.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => vite.kill(signal));
