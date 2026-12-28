/**
 * Starts the servers the end-to-end tests need, together, and says when all of them answer. Playwright waits for each
 * of its own `webServer`s before it starts the next, which takes about three times as long.
 */
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ACCESS_URL, APP_URL, BUILT_URL, SERVERS_READY } from "./addresses.ts";

const SERVERS = [
  // Vite's "test" mode: the dev picker, with the settings in .dev.vars.test.
  { mode: "test", url: `${APP_URL}/api/dev/users`, stderr: "inherit" },
  // Any other mode runs as production does, so requests need Cloudflare Access (.dev.vars.access).
  // Its log is left out: every refusal the tests cause is written there.
  { mode: "access", url: ACCESS_URL, stderr: "ignore" },
  // The app as it's built to deploy, with the "test" mode's dev picker. Left out when no test needs it (e2e/run.ts).
  ...(process.env.ALLOT_E2E_SKIP_BUILT
    ? []
    : [{ mode: "built", url: `${BUILT_URL}/api/dev/users`, stderr: "inherit" } as const]),
] as const;

const answers = (url: string) =>
  fetch(url, { signal: AbortSignal.timeout(5000) }).then(
    (response) => response.ok,
    () => false,
  );

const script = join(dirname(fileURLToPath(import.meta.url)), "server.ts");
const servers = SERVERS.map(({ mode, stderr }) => {
  const server = spawn(process.execPath, [script, mode], { stdio: ["ignore", "ignore", stderr] });
  // Without one of them the tests can't run, so the rest stop too.
  server.on("exit", (code) => {
    console.error(`The "${mode}" server stopped.`);
    stop();
    process.exit(code || 1);
  });
  return server;
});
function stop() {
  for (const server of servers) {
    server.removeAllListeners("exit");
    server.kill();
  }
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    stop();
    process.exit(0);
  });

await Promise.all(
  SERVERS.map(async ({ url }) => {
    while (!(await answers(url))) await new Promise((resolve) => setTimeout(resolve, 100));
  }),
);
console.log(SERVERS_READY);
