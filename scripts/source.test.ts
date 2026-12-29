import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CiRun, sourceIn } from "./source";

let folder: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, encoding: "utf8" }).trim();

function write(path: string, text: string) {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
}

/** Commits a file, and gives the commit's ID. */
function commit(path: string, text: string): string {
  write(path, text);
  git("add", "--all");
  git("-c", "user.name=Sam", "-c", "user.email=sam@example.com", "commit", "--quiet", "--no-verify", "-m", path);
  return git("rev-parse", "HEAD");
}

const lock = (packages: object) => JSON.stringify({ packages });
const run = (sha: string, conclusion: string | null): CiRun => ({
  head_sha: sha,
  status: conclusion ? "completed" : "in_progress",
  conclusion,
  html_url: `https://github.com/run/${conclusion}`,
});
const ciWith = async (...runs: CiRun[]) => (await sourceIn(folder, async () => runs)).ci?.result;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "allot-source-"));
  write("package-lock.json", lock({}));
  git("init", "--quiet");
  git("config", "core.hooksPath", "/dev/null");
  git("remote", "add", "origin", "git@github.com:sam/allot.git");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("what a deploy would send", () => {
  it("lists changed, new and deleted files, but not docs or what git ignores", async () => {
    commit("src/gone.ts", "1");
    commit("src/changed.ts", "1");
    commit(".gitignore", "private/\n");
    rmSync(join(folder, "src/gone.ts"));
    for (const path of ["src/changed.ts", "migrations/new one.sql", "README.md", "docs/a.txt", "private/b.json"])
      write(path, "2");
    const { uncommitted } = await sourceIn(folder, async () => []);
    expect(uncommitted.toSorted()).toEqual(["migrations/new one.sql", "src/changed.ts", "src/gone.ts"]);
  });

  it("asks about the repository it was cloned from", async () => {
    commit("a.ts", "1");
    const asked: string[] = [];
    const runs = async (repository: string) => {
      asked.push(repository);
      return [];
    };
    for (const url of [
      "git@github.com:sam/allot.git",
      "https://github.com/sam/allot",
      "https://github.com/sam/a.b.git",
    ]) {
      git("remote", "set-url", "origin", url);
      await sourceIn(folder, runs);
    }
    expect(asked).toEqual(["sam/allot", "sam/allot", "sam/a.b"]);
    git("remote", "set-url", "origin", "https://example.com/sam/allot.git");
    expect((await sourceIn(folder, runs)).ci).toBeNull();
  });

  it("goes by the runs for this code, whichever commit they were for", async () => {
    const before = commit("a.ts", "1");
    const code = commit("a.ts", "2");
    const docs = commit("docs/a.md", "1");
    expect(await ciWith(run(before, "success"))).toBe("none");
    expect(await ciWith(run(code, "success"))).toBe("passed");
    expect(await ciWith(run(docs, "success"))).toBe("passed");
    expect(await ciWith(run("f".repeat(40), "success"))).toBe("none");
    commit("a.ts", "3");
    expect(await ciWith(run(docs, "success"))).toBe("none");
  });

  it("needs one run that passed, and leaves out cancelled ones", async () => {
    const sha = commit("a.ts", "1");
    expect(await ciWith(run(sha, "failure"), run(sha, "success"))).toBe("passed");
    expect(await ciWith(run(sha, "cancelled"), run(sha, "failure"))).toBe("failed");
    expect(await ciWith(run(sha, null), run(sha, "failure"))).toBe("running");
    expect(await ciWith(run(sha, "cancelled"))).toBe("none");
  });

  it("says so when GitHub can't be asked", async () => {
    commit("a.ts", "1");
    const { ci } = await sourceIn(folder, async () => {
      throw new Error("offline");
    });
    expect(ci).toEqual({ result: "unknown" });
  });

  it("has nothing to compare in a downloaded ZIP, even inside another repository", async () => {
    write("inner/package-lock.json", lock({}));
    const none = { oldPackages: [], uncommitted: [], ci: null };
    expect(await sourceIn(join(folder, "inner"), async () => [])).toEqual(none);
    rmSync(join(folder, ".git"), { recursive: true });
    expect(await sourceIn(folder, async () => [])).toEqual(none);
  });

  it("finds packages that are missing or at another version, apart from optional ones that are missing", async () => {
    write(
      "package-lock.json",
      lock({
        "": { version: "0.1.0" },
        "node_modules/hono": { version: "5.0.4" },
        "node_modules/a/node_modules/@b/c": { version: "2.0.0" },
        "node_modules/zod": { version: "4.0.0" },
        "node_modules/for-windows": { version: "1.0.0", optional: true },
      }),
    );
    const old = async () => (await sourceIn(folder, async () => [])).oldPackages;
    expect(await old()).toEqual(["hono", "@b/c", "zod"]);
    write(
      "node_modules/.package-lock.json",
      lock({ "node_modules/hono": { version: "5.0.4" }, "node_modules/zod": { version: "3.9.0" } }),
    );
    expect(await old()).toEqual(["@b/c", "zod"]);
  });

  it("leaves out what CI does", () => {
    const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
    expect(workflow.match(/paths-ignore: .*/g)).toEqual(Array(2).fill('paths-ignore: ["**/*.md", "docs/**"]'));
  });
});
