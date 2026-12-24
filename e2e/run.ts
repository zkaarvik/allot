/**
 * Runs the end-to-end tests, one run at a time on this computer: `npm run test:e2e -- <Playwright's arguments>`.
 * Every run uses the same ports, and runs in one folder share test-results, so a second run waits for the first.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Whoever listens on this port has the turn. The system frees it however the run ends, so no turn is left behind.
const TURN_PORT = 5183;
const WAIT_MINUTES = 15;

const takeTurn = () =>
  new Promise<boolean>((resolve, reject) => {
    const turn = createServer();
    turn.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRINUSE" ? resolve(false) : reject(error),
    );
    turn.listen(TURN_PORT, "127.0.0.1", () => resolve(true));
  });

const giveUpAt = Date.now() + WAIT_MINUTES * 60_000;
let said = false;
while (!(await takeTurn())) {
  if (!said) console.log("Waiting for another end-to-end run to finish.");
  said = true;
  if (Date.now() > giveUpAt) {
    console.error(`Another end-to-end run still has port ${TURN_PORT} after ${WAIT_MINUTES} minutes.`);
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
}

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const tests = spawn(join(root, "node_modules", ".bin", "playwright"), ["test", ...process.argv.slice(2)], {
  cwd: root,
  env: { ...process.env, ALLOT_E2E_QUEUED: "1" },
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => tests.kill(signal));
tests.on("exit", (code) => process.exit(code ?? 1));
