/**
 * `npm run deploy`: puts Allot on Cloudflare, the first time and every time after.
 *
 * It checks that the installed packages are up to date, and asks before sending changes that aren't committed. Then it
 * signs in to Cloudflare if needed, finds the database Allot uses (or offers to create one named `allot`),
 * uses the Cloudflare Access application that protects Allot's address (or offers to set one up), sets the
 * secrets that are missing, offers weekly backups (`-- --backups` offers them again), builds, applies the
 * migrations and deploys. Last, it works out again any stored totals the new version counts differently.
 * `-- --database <name>` switches to another database, such as one a backup was
 * loaded into. The database's ID is only given to the commands it runs, so nothing in the terminal points
 * local tools at production afterwards.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { Encrypter } from "age-encryption";
import { BACKUP_BUCKET, BACKUP_FOLDER } from "../src/domain/backup.ts";
import { plural } from "../src/domain/words.ts";
import { publicKeyOf } from "./backupKey.ts";
import { type Database, databases, liveDatabaseId, NAME, type Read, readCf, root, Stop } from "./cf.ts";
import { backupOf, readProgress, tokenKeyOf } from "./restored.ts";
import { type Source, sourceIn } from "./source.ts";
import { updateTotals } from "./totals.ts";

/** The answer that asks for a free workers.dev address instead of one on a domain. */
const FREE = "";

/** Where a key pair made here is kept until it's in a password manager. Git ignores the folder. */
const KEY_FILE = "private/allot-backup-key.txt";

/** What the deploy needs from outside, so tests can stand in for Cloudflare. */
export interface Tools {
  /** Runs a `cf` command that answers in JSON. Throws when the command fails. */
  read: Read;
  /** Runs a command with its output shown. Throws when it fails. */
  run: (command: "cf" | "vite", args: string[], env?: Record<string, string>) => void;
  /** Whether the folder's packages are up to date, and its changes committed. */
  source: () => Source;
  ask: (question: string) => Promise<string>;
  say: (message: string) => void;
  /** The public key of the pair in KEY_FILE, which is made if it isn't there. */
  backupKey: () => Promise<string>;
  /** A backup that `npm run backup:upload` loaded: whether all of it is there and checked, and the key its bank links need. Null when it isn't on this computer. */
  uploaded: (backup: string) => { checked: boolean; tokenKey: string } | null;
  /** Calls `use` with the path of a private file holding the secrets, and deletes it afterwards. */
  withSecretsFile: (secrets: Record<string, string>, use: (path: string) => void) => void;
}

export async function deploy(tools: Tools, options: { backups?: boolean; database?: string } = {}): Promise<void> {
  const { read, say } = tools;
  await checkSource(tools);
  signIn(tools);
  // Everything that can stop the deploy or needs an answer comes before anything changes, as far as it can.
  const isNew = !(read(["workers", "list"]) as { name: string }[]).some((w) => w.name === NAME);
  let set = new Set(
    isNew ? [] : (read(["workers", "secrets", "list", "--worker", NAME]) as { name: string }[]).map((s) => s.name),
  );
  const chosenDatabase = await chooseDatabase(tools, isNew, isNew ? null : liveDatabaseId(read), options.database);
  let databaseId = chosenDatabase.id;
  const served = isNew ? null : servedAt(worker(read));
  if (served) refuseIfOpenToAll(read, served);
  // Access goes with an address, so a new address needs it checked even when the Worker has Access settings.
  const teamDomain = !served || !set.has("ACCESS_TEAM_DOMAIN") || !set.has("ACCESS_AUD") ? accessTeam(read) : null;

  let backups: Backups | null = null;
  // The last questions, then what they were about.
  const agree = async () => {
    if (!databaseId) await agreeToDatabase(tools);
    backups ??= await chooseBackups(tools, set, options.backups ?? false);
    return backups;
  };

  let address = served ?? (await askAddress(tools));
  if (address === FREE) {
    if (isNew) {
      // Only a Worker that's there says what its free address is. Without an address, nobody can open it.
      const chosen = await agree();
      databaseId ??= createDatabase(tools);
      if (chosen.on) createBucket(tools);
      say("\nPutting Allot on Cloudflare without an address first, to find out its free one. Nobody can open it yet.");
      const secrets = missingSecrets(
        tools,
        set,
        { ACCESS_TEAM_DOMAIN: "none", ACCESS_AUD: "none" },
        chosen,
        chosenDatabase.tokenKey,
      );
      release(tools, databaseId, null, secrets, chosen);
      set = new Set(Object.keys(secrets));
      backups = { ...chosen, publicKey: null };
    }
    address = freeAddress(worker(read));
    say(`\nAllot's address will be ${address}`);
  }

  const access = teamDomain ? await chooseAccess(tools, address, teamDomain) : null;
  const chosen = await agree();
  databaseId ??= createDatabase(tools);
  if (chosen.on) createBucket(tools);
  const secrets = missingSecrets(
    tools,
    set,
    access && { ACCESS_TEAM_DOMAIN: access.teamDomain, ACCESS_AUD: access.aud ?? createAccess(tools, address, access) },
    chosen,
    chosenDatabase.tokenKey,
  );

  // A free address is given every time, or the deploy would turn it off. An address on a domain is only given
  // the first time: without one, cf leaves the Worker's domains as they are.
  release(tools, databaseId, !served || isFree(address) ? address : null, secrets, chosen);
  say(`\nDeployed: https://${address}${served ? "" : "\nA new address can take a few minutes to start working."}`);
  if (chosenDatabase.after) say(chosenDatabase.after);
  if (chosen.keyMade) say(SAVE_THE_KEY);
  await bringTotalsUpToDate(tools, databaseId);
}

/** After the new Worker is in place: the one before would store the old totals again with the next change. */
async function bringTotalsUpToDate({ read, say }: Tools, databaseId: string) {
  try {
    const plans = await updateTotals(read, databaseId);
    if (plans > 0)
      say(`Worked out the totals of ${plural(plans, "plan", "plans")} again, for how this version counts.`);
  } catch (error) {
    // Drizzle's own message is only the query.
    const why = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    throw new Stop(
      `Allot is deployed, but some plans may show old totals, because working them out again didn't finish. Run npm run deploy again.\n\n${why instanceof Error ? why.message : String(why)}`,
      { cause: error },
    );
  }
}

/** Stops when the installed packages are out of date, and asks before deploying changes that aren't committed. */
async function checkSource({ source, ask, say }: Tools) {
  const { oldPackages, uncommitted } = source();
  if (oldPackages.length > 0)
    throw new Stop(
      `The installed packages aren't the ones this version was tested with (${someOf(oldPackages)}), so nothing was deployed. Run npm install, then deploy again.`,
    );
  if (uncommitted.length === 0) return;
  say(`These files have been changed since you got the code or last committed: ${someOf(uncommitted)}.`);
  if (!isYes(await ask("Deploy them anyway? (y/N) "))) throw new Stop("Nothing was deployed.");
}

/** The first few names in a list, and how many more there are. */
const someOf = (names: string[]) =>
  names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");

/** Builds, applies the migrations and deploys. The build holds the database's ID and the address, and what's deployed is that build. */
function release(
  { read, run, withSecretsFile }: Tools,
  databaseId: string,
  address: string | null,
  secrets: Record<string, string>,
  backups: Backups,
) {
  run("vite", ["build"], {
    ALLOT_D1_DATABASE_ID: databaseId,
    ...(address ? { ALLOT_ADDRESS: address } : {}),
    ...(backups.on ? { ALLOT_BACKUPS: "1" } : {}),
  });
  run("cf", ["d1", "migrations", "apply", databaseId]);
  // Answering no to cf's question also counts as success, so look at what's left.
  if ((read(["d1", "migrations", "list", databaseId]) as unknown[]).length > 0)
    throw new Stop("The database isn't up to date, so nothing was deployed.");
  if (Object.keys(secrets).length === 0) run("cf", ["deploy", "--prebuilt"]);
  else withSecretsFile(secrets, (path) => run("cf", ["deploy", "--prebuilt", "--secrets-file", path]));
}

interface Worker {
  references: { domains: { hostname: string }[] };
  /** Its workers.dev address, which it has whether or not it's turned on. */
  subdomain: { enabled: boolean; url?: string };
}

const worker = (read: Tools["read"]) => read(["workers", "get", NAME]) as Worker;

const isFree = (address: string) => address.endsWith(".workers.dev");

/** The address the Worker is open at, or null when it has none. */
const servedAt = (w: Worker) => w.references.domains[0]?.hostname ?? (w.subdomain.enabled ? freeAddress(w) : null);

function freeAddress({ subdomain }: Worker): string {
  if (!subdomain.url)
    throw new Stop(
      "Cloudflare didn't say what Allot's workers.dev address is. Open Workers & Pages in the Cloudflare dashboard, check that you have a subdomain there, then deploy again.",
    );
  return new URL(subdomain.url).hostname;
}

const isYes = (answer: string) => /^y(es)?$/i.test(answer.trim());

/** Opens Cloudflare's sign-in when nobody is signed in. */
function signIn({ read, run, say }: Tools) {
  const signedIn = () => (read(["auth", "whoami"]) as { authenticated: boolean }).authenticated;
  if (signedIn()) return;
  say("Sign in to the Cloudflare account Allot should run in.");
  run("cf", ["auth", "login"]);
  if (!signedIn()) throw new Stop("You aren't signed in to Cloudflare, so nothing was deployed.");
}

/** Where Allot will be opened: an address on one of the account's domains, or FREE. */
async function askAddress({ read, ask, say }: Tools): Promise<string> {
  const domains = (read(["zones", "list", "--status", "active", "--per-page", "50"]) as { name: string }[]).map(
    (z) => z.name,
  );
  if (domains.length === 0) {
    say("This Cloudflare account has no domain of its own, so Allot will use a free workers.dev address.");
    return FREE;
  }
  for (;;) {
    const answer = await ask(
      `What address should Allot have? For example ${NAME}.${domains[0]}, or leave it empty for a free workers.dev address: `,
    );
    const address = answer
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/$/, "");
    if (!address) return FREE;
    if (/^[a-z0-9.-]+$/.test(address) && domains.some((d) => address === d || address.endsWith(`.${d}`)))
      return address;
    say(`That isn't on a domain in this account. Yours: ${domains.join(", ")}`);
  }
}

interface AccessApplication {
  name?: string;
  type?: string;
  aud: string;
  domain?: string;
  self_hosted_domains?: string[] | null;
  policies?: { decision?: string; include?: Record<string, unknown>[] }[];
}

/** The Access application to use: one that's there (`aud`), or a new one for these people. */
type AccessChoice =
  | { teamDomain: string; aud: string }
  | { teamDomain: string; aud: null; emails: string[]; addEmailCodes: boolean };

/**
 * Finds the Access application that protects the address, or asks whether to set one up. Nothing is
 * created yet. Allot refuses everyone without Access, so there's no carrying on without it.
 */
async function chooseAccess(tools: Tools, address: string, teamDomain: string): Promise<AccessChoice> {
  const { read, ask, say } = tools;
  const applications = accessApplications(read);
  const found = applicationOn(applications, address);
  if (found) {
    refuseOpenToAll(found);
    say(`Cloudflare Access already protects ${address} (the "${found.name}" application), so Allot will use that.`);
    return { teamDomain, aud: found.aud };
  }

  say(
    `\nAllot needs Cloudflare Access, which asks people to sign in and lets in only those you choose. Nothing protects ${address} yet.`,
  );
  if (!isYes(await ask("Set up Access for it now? (y/N) "))) {
    const aud = (
      await ask("If you've set up Access another way, paste the application's AUD tag. Leave it empty to stop here: ")
    ).trim();
    if (!aud) throw new Stop("Allot needs Cloudflare Access, so it isn't online yet.");
    const chosen = applications.find((a) => a.aud === aud);
    if (!chosen) throw new Stop("No Access application in this account has that AUD tag, so Allot isn't online yet.");
    refuseOpenToAll(chosen);
    return { teamDomain, aud };
  }

  const emails = await askEmails(tools);
  // New Zero Trust teams only let people sign in with a Cloudflare account, which most of a household won't have.
  const methods = read(["zero-trust", "identity-providers", "list"]) as { type: string }[];
  const addEmailCodes = methods.every((m) => m.type === "cloudflare");
  say(`\nAccess will let in only: ${emails.join(", ")}`);
  if (addEmailCodes)
    say(
      "They'll sign in with a code sent by email. That adds email codes to your whole Zero Trust team, so its other applications can offer them too.",
    );
  if (!isYes(await ask("Is that right? (y/N) ")))
    throw new Stop("Allot isn't online yet. Deploy again to choose who can open it.");
  return { teamDomain, aud: null, emails, addEmailCodes };
}

/** The account's Access team domain. Zero Trust can only be turned on in the dashboard. */
function accessTeam(read: Tools["read"]): string {
  let team: { auth_domain?: string } | null;
  try {
    team = read(["zero-trust", "organization", "get"]) as { auth_domain?: string } | null;
  } catch (error) {
    throw new Stop(
      `${TURN_ON_ZERO_TRUST}\n\nWhat Cloudflare said: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!team?.auth_domain) throw new Stop(TURN_ON_ZERO_TRUST);
  return team.auth_domain;
}

const TURN_ON_ZERO_TRUST = `Couldn't find a Zero Trust team, which Cloudflare Access needs. If you haven't made one:
  1. Open https://dash.cloudflare.com, select Zero Trust, and choose a team name.
  2. Choose the Free plan. Cloudflare asks for payment details, but it doesn't charge for that plan.
  3. Run npm run deploy again.`;

const accessApplications = (read: Read) =>
  read(["zero-trust", "access", "applications", "list"]) as AccessApplication[];

/** An exact match: the application that lets Plaid's webhooks past sign-in is for a path on the same address. */
const applicationOn = (applications: AccessApplication[], address: string) =>
  applications.find(
    (a) => a.type === "self_hosted" && (a.domain === address || a.self_hosted_domains?.includes(address)),
  );

/** Its policy may have been opened up in the dashboard since the last deploy. One that covers the address another way isn't found. */
function refuseIfOpenToAll(read: Read, address: string) {
  const found = applicationOn(accessApplications(read), address);
  if (found) refuseOpenToAll(found);
}

/** Everyone Access lets in can open and change every plan, so an application open to anyone isn't used. */
function refuseOpenToAll(application: AccessApplication) {
  if (application.policies?.some((p) => p.decision !== "deny" && p.include?.some((rule) => "everyone" in rule))) {
    throw new Stop(
      `The "${application.name}" Access application lets anyone in, and whoever gets in can change every plan. Limit it to your household's emails, then deploy again.`,
    );
  }
}

async function askEmails({ ask, say }: Tools): Promise<string[]> {
  for (;;) {
    const answer = await ask("Emails of everyone who should be able to open Allot, separated by commas: ");
    const emails = [
      ...new Set(
        answer
          .split(/[\s,;]+/)
          .filter(Boolean)
          .map((e) => e.toLowerCase()),
      ),
    ];
    if (emails.length === 0) throw new Stop("Access needs at least one email, so Allot isn't online yet.");
    const wrong = emails.filter((e) => !/^[^@]+@[^@]+\.[^@]+$/.test(e));
    if (wrong.length === 0) return emails;
    say(`Not an email: ${wrong.join(", ")}`);
  }
}

/** Makes the Access application, and gives its AUD tag. */
function createAccess(
  { read, say }: Tools,
  address: string,
  { emails, addEmailCodes }: { emails: string[]; addEmailCodes: boolean },
): string {
  if (addEmailCodes)
    read([
      "zero-trust",
      "identity-providers",
      "create",
      "--body",
      JSON.stringify({ name: "Email code", type: "onetimepin", config: {} }),
    ]);
  const application = {
    name: "Allot",
    type: "self_hosted",
    domain: address,
    // A month, so the phone app rarely asks to sign in.
    session_duration: "730h",
    policies: [{ name: "Allot household", decision: "allow", include: emails.map((email) => ({ email: { email } })) }],
  };
  const made = read([
    "zero-trust",
    "access",
    "applications",
    "create",
    "--body",
    JSON.stringify(application),
  ]) as AccessApplication;
  say(`Set up Cloudflare Access for ${address}.`);
  return made.aud;
}

interface ChosenDatabase {
  /** Null when there isn't one yet. */
  id: string | null;
  /** The key a restored backup's bank links need, or null to leave what's set. */
  tokenKey: string | null;
  /** To say once Allot has switched. */
  after?: string;
}

/**
 * The database to deploy with: the one Allot uses, or the first time, the one named "allot". `--database`
 * switches to another, such as one a backup was loaded into, or back again.
 */
async function chooseDatabase(
  tools: Tools,
  isNew: boolean,
  live: string | null,
  wanted?: string,
): Promise<ChosenDatabase> {
  const { read, ask } = tools;
  const all = databases(read);
  const current = all.find((d) => d.uuid === live);
  if (!wanted) {
    if (current) refuseOldDatabase(read, current);
    // Guessing could bring back the database from before a restore.
    else if (!isNew && !live && all.length > 1)
      throw new Stop(
        `Cloudflare didn't say which database Allot uses. To choose one, run npm run deploy -- --database <name>. There's ${all.map((d) => d.name).join(", ")}.`,
      );
    return { id: current?.uuid ?? firstDatabase(read, all, live), tokenKey: null };
  }

  const [database, another] = all.filter((d) => d.name === wanted);
  if (!database)
    throw new Stop(
      `This Cloudflare account has no Allot database named "${wanted}". It has: ${all.map((d) => d.name).join(", ") || "none"}.`,
    );
  if (another) throw new Stop(`This Cloudflare account has more than one database named "${wanted}".`);
  if (database === current) return { id: database.uuid, tokenKey: null };

  const backup = backupOf(wanted);
  let tokenKey: string | null = null;
  if (backup) {
    const uploaded = tools.uploaded(backup);
    if (!uploaded)
      throw new Stop(
        `"${wanted}" has to be switched to on the computer it was uploaded from, which has the key its bank links need.`,
      );
    if (!uploaded.checked)
      throw new Stop(`"${wanted}" isn't all there yet. To carry on: npm run backup:upload -- ${backup}`);
    tokenKey = uploaded.tokenKey;
  } else refuseOldDatabase(read, database);
  if (
    current &&
    !isYes(
      await ask(
        `Allot uses "${current.name}" now. Anything entered there that isn't in "${wanted}" won't show after switching. Switch? (y/N) `,
      ),
    )
  )
    throw new Stop("Nothing was deployed.");
  return {
    id: database.uuid,
    tokenKey,
    after: `Allot now uses "${wanted}".${current ? ` "${current.name}" is still there and hasn't changed. To go back: npm run deploy -- --database ${current.name}` : ""}`,
  };
}

function firstDatabase(read: Read, all: Database[], live: string | null): string | null {
  const found = all.filter((d) => d.name === NAME);
  if (found.length > 1) throw new Stop(`This Cloudflare account has more than one database named "${NAME}".`);
  // Going back to an older database has to be somebody's choice.
  if (live && all.length > 0)
    throw new Stop(
      `The database Allot was using is gone. To use another one, run npm run deploy -- --database <name>. There's ${all.map((d) => d.name).join(", ")}.`,
    );
  if (!found[0]) return null;
  refuseOldDatabase(read, found[0]);
  return found[0].uuid;
}

async function agreeToDatabase({ ask }: Tools) {
  if (!isYes(await ask(`This Cloudflare account has no database named "${NAME}". Create an empty one? (y/N) `)))
    throw new Stop("Nothing was deployed.");
}

/** Makes the production database, and gives its ID. */
function createDatabase({ read, say }: Tools): string {
  const made = read(["d1", "create", "--name", NAME]) as { uuid: string };
  say(`Created the "${NAME}" database.`);
  return made.uuid;
}

/**
 * The migrations were made into one on Dec 22, 2026, under the first one's name. A database from before
 * that has recorded the name already, so it would skip the new one and be left without most tables.
 */
function refuseOldDatabase(read: Read, { name, uuid: id }: Database) {
  const [answer] = read(["d1", "query", id, "--sql", "SELECT name FROM sqlite_master WHERE type = 'table'"]) as {
    results: { name: string }[];
  }[];
  const tables = new Set(answer?.results.map((t) => t.name));
  if (tables.has("d1_migrations") && tables.has("households") && !tables.has("transactions")) {
    throw new Stop(
      `The "${name}" database is from an early version and can't be updated. If nothing in it is needed, delete it and deploy again:\n  npx cf d1 delete ${id}`,
    );
  }
}

const BACKUP_KEY = "BACKUP_PUBLIC_KEY";

interface Backups {
  on: boolean;
  /** The public key to send, "none" when backups were turned down, or null to leave what's set. */
  publicKey: string | null;
  /** The private key was made here, and has to be saved. */
  keyMade: boolean;
}

/**
 * Whether to make weekly backups. Asked once: turning them down is kept as the key "none", and they're on when
 * there's a key and a bucket. Asking for them with `--backups` also changes the key of ones that are on.
 */
async function chooseBackups(tools: Tools, set: Set<string>, askedFor: boolean): Promise<Backups> {
  const { ask, say } = tools;
  if (set.has(BACKUP_KEY) && !askedFor) {
    const on = findBucket(tools) === "there";
    if (!on) say("Weekly backups are off. To set them up: npm run deploy -- --backups");
    return { on, publicKey: null, keyMade: false };
  }
  if (!askedFor) {
    say(
      "\nAllot can back itself up every week, encrypted, to Cloudflare R2, and keep each backup for a year. R2 is free for this much, but has to be turned on for the account first, and Cloudflare asks for payment details.",
    );
    if (!isYes(await ask("Set up weekly backups? (y/N) "))) return { on: false, publicKey: "none", keyMade: false };
  }
  const bucket = findBucket(tools);
  if (bucket === "no R2") throw new Stop(TURN_ON_R2);

  say(
    "\nBackups are encrypted to an age key pair. Allot only gets the public key, so nobody can open one without the private key.",
  );
  if (bucket === "there" && set.has(BACKUP_KEY))
    say(
      "This replaces the key Allot has now. Backups made until today still need the private key they were made with, so keep it.",
    );
  for (;;) {
    const key = (await ask("Paste a public key (age1…), or leave this empty to make a new pair: ")).trim();
    if (!key) return { on: true, publicKey: await tools.backupKey(), keyMade: true };
    if (isPublicKey(key)) return { on: true, publicKey: key, keyMade: false };
    say(
      key.toUpperCase().startsWith("AGE-SECRET-KEY-")
        ? "That's the private key, which Allot must not have. Paste the public one, which starts with age1."
        : "That isn't an age public key, which starts with age1.",
    );
  }
}

function isPublicKey(key: string): boolean {
  try {
    new Encrypter().addRecipient(key);
    return true;
  } catch {
    return false;
  }
}

const TURN_ON_R2 = `R2 isn't turned on for this Cloudflare account, so nothing was deployed. To turn it on:
  1. Open https://dash.cloudflare.com and choose R2.
  2. Go through its checkout. Cloudflare asks for payment details, but the first 10 GB are free.
  3. Run npm run deploy again. To go without backups, answer no when it asks.`;

const SAVE_THE_KEY = `
Now save the backups' private key. It's in ${KEY_FILE}.
  1. Copy the whole file into your password manager.
  2. Delete the file.
Without it no backup can ever be opened, and nobody can get it back for you.`;

function findBucket({ read }: Tools): "there" | "missing" | "no R2" {
  try {
    const { buckets } = read(["r2", "buckets", "list", "--name-contains", BACKUP_BUCKET]) as {
      buckets: { name: string }[];
    };
    return buckets.some((b) => b.name === BACKUP_BUCKET) ? "there" : "missing";
  } catch (error) {
    // Cloudflare's error 10042: "Please enable R2 through the Cloudflare Dashboard."
    if (error instanceof Error && /10042|enable R2/i.test(error.message)) return "no R2";
    // Anything else has to stop the deploy: carrying on would turn off backups that work.
    throw error;
  }
}

const YEAR_RULE = {
  id: "allot-delete-after-a-year",
  enabled: true,
  conditions: { prefix: BACKUP_FOLDER },
  deleteObjectsTransition: { condition: { type: "Age", maxAge: 365 * 24 * 60 * 60 } },
};

/** Makes the bucket if it isn't there, with the rule that deletes backups after a year. Rules it has already stay. */
function createBucket(tools: Tools) {
  const { read, say } = tools;
  const isNew = findBucket(tools) !== "there";
  if (isNew) {
    read(["r2", "buckets", "create", "--name", BACKUP_BUCKET]);
    say(`Created the "${BACKUP_BUCKET}" bucket.`);
  }
  const { rules = [] } = read(["r2", "buckets", "lifecycle", "get", BACKUP_BUCKET]) as { rules?: { id: string }[] };
  if (rules.some((r) => r.id === YEAR_RULE.id)) return;
  read([
    "r2",
    "buckets",
    "lifecycle",
    "replace",
    BACKUP_BUCKET,
    "--force",
    "--body",
    JSON.stringify({ rules: [...rules, YEAR_RULE] }),
  ]);
  say("Backups will be deleted after a year.");
}

/** The secrets to send: Access's settings if they were chosen now, and any other the Worker doesn't have. Another that's set is never replaced. */
function missingSecrets(
  { say }: Tools,
  set: Set<string>,
  access: Record<string, string> | null,
  backups: Backups,
  tokenKey: string | null,
): Record<string, string> {
  const secrets = { ...access };
  // A restored database's bank links were encrypted with the key in its backup.
  if (tokenKey) secrets["TOKEN_ENC_KEY"] = tokenKey;
  if (backups.publicKey) secrets[BACKUP_KEY] = backups.publicKey;
  if (!tokenKey && !set.has("TOKEN_ENC_KEY")) {
    secrets["TOKEN_ENC_KEY"] = randomBytes(32).toString("base64");
    say("Making a new key to encrypt bank links with (TOKEN_ENC_KEY).");
  }
  for (const name of ["PLAID_CLIENT_ID", "PLAID_SECRET"]) {
    if (set.has(name)) continue;
    secrets[name] = "none";
    say(`${name} isn't set, so Plaid stays off.`);
  }
  return secrets;
}

/** The terminal's variables, without those that would change what's built: only the deploy itself sets ALLOT_ ones. */
const ownEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_ENV" && !name.startsWith("ALLOT_")));

/** The real tools: `cf` and `vite` from this project, and the terminal. */
function terminalTools(): Tools {
  const bin = (name: string) => join(root, "node_modules", ".bin", name);
  return {
    read: readCf,
    run(command, args, env = {}) {
      const done = spawnSync(bin(command), args, { cwd: root, stdio: "inherit", env: { ...ownEnv(), ...env } });
      if (done.status !== 0)
        throw new Stop(`${command} ${args[0]} didn't finish, so the deploy stopped there. It's safe to run again.`);
    },
    source: () => sourceIn(root),
    async ask(question) {
      if (!process.stdin.isTTY) throw new Stop(`This needs an answer, so run it in a terminal: ${question}`);
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await terminal.question(question);
      } finally {
        terminal.close();
      }
    },
    say: (message) => console.log(message),
    uploaded(backup) {
      const progress = readProgress(backup);
      return progress && { checked: progress.checked, tokenKey: tokenKeyOf(backup) };
    },
    backupKey: () => publicKeyOf(join(root, KEY_FILE)),
    withSecretsFile(secrets, use) {
      const folder = mkdtempSync(join(tmpdir(), "allot-deploy-"));
      // Ctrl-C stops the command that's running; this process carries on just long enough to delete the file.
      const carryOn = () => {};
      process.on("SIGINT", carryOn);
      try {
        // JSON, because cf lets the terminal's own variables override a .env file.
        const path = join(folder, "secrets.json");
        writeFileSync(path, JSON.stringify(secrets), { mode: 0o600 });
        use(path);
      } finally {
        rmSync(folder, { recursive: true, force: true });
        process.off("SIGINT", carryOn);
      }
    },
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: { backups: { type: "boolean", default: false }, database: { type: "string" } },
    });
    // Backup names have capitals and database names don't.
    await deploy(terminalTools(), { ...values, database: values.database?.toLowerCase() });
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    console.error(`\n${error.message}`);
    process.exitCode = 1;
  }
}
