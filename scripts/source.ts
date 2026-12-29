/** What a deploy would send from a folder: whether it's what was committed, and whether CI passed for it. */
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

export interface Source {
  /** Packages that aren't at the version in package-lock.json, which is what CI tests. */
  oldPackages: string[];
  /** Files with changes that aren't committed, new ones too. */
  uncommitted: string[];
  /** What CI said about the last commit. Null when there's no CI to ask: a downloaded ZIP, or a copy that isn't on GitHub. */
  ci: Ci | null;
}

export interface Ci {
  /** "none" when it never ran to the end for this code, "unknown" when GitHub couldn't be asked. */
  result: "passed" | "failed" | "running" | "none" | "unknown";
  /** The run's page. */
  url?: string;
}

/** A run of the CI workflow, as GitHub's API gives it. */
export interface CiRun {
  head_sha: string;
  status: string;
  conclusion: string | null;
  html_url: string;
}

/** The latest runs for pushes, newest first. */
export type CiRuns = (repository: string) => Promise<CiRun[]>;

/** What CI doesn't run for, as in `paths-ignore` in .github/workflows/ci.yml. Changes to it are never deployed. */
const NOT_DOCS = ["--", ".", ":(exclude,glob)**/*.md", ":(exclude)docs"];

export async function sourceIn(folder: string, runs: CiRuns = githubRuns): Promise<Source> {
  const git = (...args: string[]) => spawnSync("git", args, { cwd: folder, encoding: "utf8" });
  const oldPackages = oldPackagesIn(folder);

  // A ZIP unpacked inside some other project's repository isn't a checkout of Allot.
  const top = git("rev-parse", "--show-toplevel");
  if (top.status !== 0 || realpathSync(top.stdout.trim()) !== realpathSync(folder))
    return { oldPackages, uncommitted: [], ci: null };

  const status = git("status", "--porcelain", "--no-renames", "--untracked-files=all", "-z", ...NOT_DOCS);
  if (status.status !== 0) throw new Error(`git status didn't work.\n${status.stderr}`);
  const uncommitted = status.stdout
    .split("\0")
    .filter(Boolean)
    .map((line) => line.slice(3));

  const repository = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(
    git("remote", "get-url", "origin").stdout.trim(),
  )?.[1];
  if (!repository) return { oldPackages, uncommitted, ci: null };

  let all: CiRun[];
  try {
    all = await runs(repository);
  } catch {
    return { oldPackages, uncommitted, ci: { result: "unknown" } };
  }
  // CI runs for the last commit of a push, and not for docs. So look for runs on the same code, whatever the commit.
  const same = all.filter(
    ({ head_sha: sha }) => /^[0-9a-f]{40}$/.test(sha) && git("diff", "--quiet", sha, "HEAD", ...NOT_DOCS).status === 0,
  );
  return { oldPackages, uncommitted, ci: resultOf(same) };
}

/** One pass is enough. Otherwise the newest run that says something counts. */
function resultOf(runs: CiRun[]): Ci {
  const passed = runs.find((r) => r.conclusion === "success");
  if (passed) return { result: "passed", url: passed.html_url };
  const latest = runs.find((r) => r.conclusion !== "cancelled" && r.conclusion !== "skipped");
  if (!latest) return { result: "none" };
  return { result: latest.status === "completed" ? "failed" : "running", url: latest.html_url };
}

/** Asked without signing in, so it works for anyone's copy of a public repository. */
const githubRuns: CiRuns = async (repository) => {
  const answer = await fetch(
    `https://api.github.com/repos/${repository}/actions/workflows/ci.yml/runs?event=push&per_page=100`,
    { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(10_000) },
  );
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`);
  return ((await answer.json()) as { workflow_runs: CiRun[] }).workflow_runs;
};

type Packages = Record<string, { version?: string; optional?: boolean }>;

/** Compares package-lock.json with the record npm keeps of what it installed. */
function oldPackagesIn(folder: string): string[] {
  const packages = (file: string) =>
    (JSON.parse(readFileSync(join(folder, file), "utf8")) as { packages: Packages }).packages;
  const wanted = packages("package-lock.json");
  let installed: Packages;
  try {
    installed = packages("node_modules/.package-lock.json");
  } catch {
    installed = {};
  }
  return Object.entries(wanted)
    .filter(([path, { version, optional }]) => {
      if (!path) return false;
      const there = installed[path];
      // An optional one may be for another kind of computer.
      return there ? there.version !== version : !optional;
    })
    .map(([path]) => path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length));
}
