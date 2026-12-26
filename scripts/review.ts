/**
 * Serves a pull request beside your own copy, with made-up budgets: `npm run review 42`. It's checked out in
 * .claude/worktrees/review-42, so your folder and your local data aren't touched. Run it again for the latest
 * commits. Each run also removes the folders of pull requests that have been merged or closed.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const worktrees = join(root, ".claude", "worktrees");

const run = (command: string, args: string[], cwd = root) => {
  execFileSync(command, args, { cwd, stdio: "inherit" });
};

interface PullRequest {
  title: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isCrossRepository: boolean;
}

function pullRequest(number: string): PullRequest {
  const fields = "title,state,isCrossRepository";
  const said = execFileSync("gh", ["pr", "view", number, "--json", fields], { cwd: root, encoding: "utf8" });
  return JSON.parse(said) as PullRequest;
}

function removeFinished(except: string) {
  if (!existsSync(worktrees)) return;
  for (const name of readdirSync(worktrees)) {
    const number = /^review-(\d+)$/.exec(name)?.[1];
    if (!number || number === except) continue;
    try {
      if (pullRequest(number).state === "OPEN") continue;
      // Without --force, git keeps a folder that has changes of its own.
      run("git", ["worktree", "remove", join(worktrees, name)]);
    } catch {
      console.warn(`${name} is still in .claude/worktrees.`);
    }
  }
}

const number = process.argv[2] ?? "";
if (!/^\d+$/.test(number)) {
  console.error("Say which pull request: npm run review 42");
  process.exit(1);
}

const { title, state, isCrossRepository } = pullRequest(number);
if (isCrossRepository) {
  // This runs the pull request's code on your computer, and anyone can open one from a fork.
  console.error(`#${number} comes from someone's fork, so it isn't run here. Read it on GitHub first.`);
  process.exit(1);
}
console.log(`#${number} ${title}${state === "OPEN" ? "" : ` (${state.toLowerCase()})`}`);
removeFinished(number);

const folder = join(worktrees, `review-${number}`);
const again = existsSync(folder);
// Each worktree has a FETCH_HEAD of its own, so the fetch runs where it's then read.
run("git", ["fetch", "--quiet", "origin", `pull/${number}/head`], again ? folder : root);
if (again) run("git", ["checkout", "--quiet", "--detach", "FETCH_HEAD"], folder);
else run("git", ["worktree", "add", "--quiet", "--detach", folder, "FETCH_HEAD"]);

run("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"], folder);
const server = spawn("npm", ["run", "dev:sample"], { cwd: folder, stdio: "inherit" });
server.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => server.kill(signal));
