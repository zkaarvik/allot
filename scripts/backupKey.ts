/** The age key pairs backups are encrypted to (technical design §16), each kept in a file git ignores. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { generateIdentity, identityToRecipient } from "age-encryption";
import { root, Stop } from "./cf.ts";

/** For backups made by the dev server, which only ever hold local data. Made the first time it starts. */
export const DEV_KEY_FILE = join(root, ".cloudflare", "dev-backup-key.txt");

/** The public key of the pair in this file. Makes the pair first when there's no file, and never replaces one. */
export async function publicKeyOf(path: string): Promise<string> {
  if (!existsSync(path)) {
    const made = await generateIdentity();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      `# The private key for Allot's backups. Without it they can't be opened.\n# Public key: ${await identityToRecipient(made)}\n${made}\n`,
      { mode: 0o600, flag: "wx" },
    );
  }
  const identity = readFileSync(path, "utf8")
    .split("\n")
    .find((line) => line.startsWith("AGE-SECRET-KEY-"));
  if (!identity) throw new Stop(`${path} is there but has no age private key in it. Move it away, then try again.`);
  return identityToRecipient(identity.trim());
}
