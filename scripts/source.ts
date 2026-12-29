/** What a deploy would send from a folder: whether its packages are up to date, and its changes committed. */
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

export interface Source {
  /** Packages that aren't at the version in package-lock.json, which are the ones Allot is tested with. */
  oldPackages: string[];
  /** Files with changes that aren't committed, new ones too. */
  uncommitted: string[];
}

/**
 * Docs are never deployed, and `npm install` can change package-lock.json by itself: what matters there is
 * whether the installed packages match it.
 */
const DEPLOYED = ["--", ".", ":(exclude,glob)**/*.md", ":(exclude)docs", ":(exclude)package-lock.json"];

export function sourceIn(folder: string): Source {
  const git = (...args: string[]) => spawnSync("git", args, { cwd: folder, encoding: "utf8" });
  const oldPackages = oldPackagesIn(folder);

  // A ZIP unpacked inside some other project's repository isn't a checkout of Allot.
  const top = git("rev-parse", "--show-toplevel");
  if (top.status !== 0 || realpathSync(top.stdout.trim()) !== realpathSync(folder))
    return { oldPackages, uncommitted: [] };

  const status = git("status", "--porcelain", "--no-renames", "--untracked-files=all", "-z", ...DEPLOYED);
  if (status.status !== 0) throw new Error(`git status didn't work.\n${status.stderr}`);
  const uncommitted = status.stdout
    .split("\0")
    .filter(Boolean)
    .map((line) => line.slice(3));

  return { oldPackages, uncommitted };
}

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
