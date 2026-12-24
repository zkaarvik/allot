/** What the scripts that work on the Cloudflare account share. */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** The Worker's name, and the first production database's. */
export const NAME = "allot";

/** Stops a script with a message for whoever ran it. */
export class Stop extends Error {}

/** Runs a `cf` command that answers in JSON. Throws when the command fails. */
export type Read = (args: string[]) => unknown;

export const readCf: Read = (args) => {
  // A page of rows can be more than the 1 MB Node keeps by default.
  const done = spawnSync(join(root, "node_modules", ".bin", "cf"), args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
  if (done.status !== 0)
    throw new Stop(`cf ${args.slice(0, 2).join(" ")} didn't work.\n${done.stderr ?? ""}${done.error?.message ?? ""}`);
  return JSON.parse(done.stdout);
};

export interface Database {
  name: string;
  uuid: string;
}

/** Allot's databases in this account: the first one, and any a backup was loaded into. */
export const databases = (read: Read) =>
  (read(["d1", "list", "--name", NAME]) as Database[]).filter((d) => d.name === NAME || d.name.startsWith(`${NAME}-`));

/** The ID of the database the deployed Worker uses, or null when nothing is deployed. */
export function liveDatabaseId(read: Read): string | null {
  if (!(read(["workers", "list"]) as { name: string }[]).some((w) => w.name === NAME)) return null;
  const { deployments } = read(["workers", "deployments", "list", "--worker", NAME]) as {
    deployments: { created_on: string; versions: { version_id: string }[] }[];
  };
  const latest = deployments.toSorted((a, b) => b.created_on.localeCompare(a.created_on))[0];
  if (!latest?.versions[0]) return null;
  const { bindings = [] } = read(["workers", "versions", "get", latest.versions[0].version_id, "--worker", NAME]) as {
    bindings?: { type: string; name: string; database_id?: string }[];
  };
  return bindings.find((b) => b.type === "d1" && b.name === "DB")?.database_id ?? null;
}
