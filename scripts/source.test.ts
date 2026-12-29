import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sourceIn } from "./source";

let folder: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, encoding: "utf8" }).trim();

function write(path: string, text: string) {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
}

function commit(path: string, text: string) {
  write(path, text);
  git("add", "--all");
  git("-c", "user.name=Sam", "-c", "user.email=sam@example.com", "commit", "--quiet", "--no-verify", "-m", path);
}

const lock = (packages: object) => JSON.stringify({ packages });

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "allot-source-"));
  write("package-lock.json", lock({}));
  git("init", "--quiet");
  git("config", "core.hooksPath", "/dev/null");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("what a deploy would send", () => {
  it("lists changed, new and deleted files, but not docs, the lockfile or what git ignores", () => {
    commit("src/gone.ts", "1");
    commit("src/changed.ts", "1");
    commit(".gitignore", "private/\n");
    rmSync(join(folder, "src/gone.ts"));
    for (const path of ["src/changed.ts", "migrations/new one.sql", "README.md", "docs/a.txt", "private/b.json"])
      write(path, "2");
    write("package-lock.json", lock({ "node_modules/for-windows": { version: "1.0.0", optional: true } }));
    const { uncommitted } = sourceIn(folder);
    expect(uncommitted.toSorted()).toEqual(["migrations/new one.sql", "src/changed.ts", "src/gone.ts"]);
  });

  it("has nothing to compare in a downloaded ZIP, even inside another repository", () => {
    write("inner/package-lock.json", lock({}));
    const none = { oldPackages: [], uncommitted: [] };
    expect(sourceIn(join(folder, "inner"))).toEqual(none);
    rmSync(join(folder, ".git"), { recursive: true });
    expect(sourceIn(folder)).toEqual(none);
  });

  it("finds packages that are missing or at another version, apart from optional ones that are missing", () => {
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
    const old = () => sourceIn(folder).oldPackages;
    expect(old()).toEqual(["hono", "@b/c", "zod"]);
    write(
      "node_modules/.package-lock.json",
      lock({ "node_modules/hono": { version: "5.0.4" }, "node_modules/zod": { version: "3.9.0" } }),
    );
    expect(old()).toEqual(["@b/c", "zod"]);
  });
});
