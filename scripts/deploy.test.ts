import { generateIdentity, identityToRecipient } from "age-encryption";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { publicKeyOf } from "./backupKey";
import { Stop } from "./cf";
import { deploy, type Tools } from "./deploy";
import { privateKeyIn } from "./restore-backup";
import type { Source } from "./source";

const ALL_SECRETS = [
  "ACCESS_TEAM_DOMAIN",
  "ACCESS_AUD",
  "TOKEN_ENC_KEY",
  "PLAID_CLIENT_ID",
  "PLAID_SECRET",
  "BACKUP_PUBLIC_KEY",
];
const CURRENT = ["d1_migrations", "households", "transactions"];

const APP = {
  name: "Allot",
  type: "self_hosted",
  aud: "aud-1",
  domain: "allot.example.com",
  self_hosted_domains: ["allot.example.com"],
  policies: [{ decision: "allow", include: [{ email: { email: "sam@example.com" } }] }],
};

interface Has {
  /** What's different about the folder. Without it, all of it is committed and passed CI. */
  source?: Partial<Source>;
  /** Cloudflare's answer leaves out the Worker's database. */
  noBinding?: boolean;
  signedOut?: boolean;
  worker?: boolean;
  addresses?: string[];
  /** Its free address is turned on. */
  workersDev?: boolean;
  secrets?: string[];
  databases?: string[];
  /** The name of the database the Worker uses, when it isn't "allot". */
  uses?: string;
  /** The upload of a backup on this computer. */
  uploaded?: { checked: boolean; tokenKey: string };
  tables?: string[];
  notApplied?: string[];
  domains?: string[];
  noZeroTrust?: boolean;
  applications?: object[];
  signInMethods?: string[];
  /** Its R2 buckets, or what cf says when it can't list them. */
  buckets?: string[] | Error;
  /** The bucket's lifecycle rules. */
  rules?: { id: string }[];
  answers?: string[];
}

/** A made-up Cloudflare account, and a record of what the deploy did to it. */
function account(has: Has) {
  const did: string[] = [];
  const said: string[] = [];
  const answers = [...(has.answers ?? [])];
  let signedIn = !has.signedOut;
  let secretsFile: Record<string, string> | null = null;
  const sent: Record<string, string>[] = [];
  const tools: Tools = {
    read(args) {
      const command = args.join(" ");
      const is = (start: string) => command.startsWith(start);
      if (is("auth whoami")) return { authenticated: signedIn };
      if (!signedIn) throw new Error("Not signed in");
      if (is("workers list")) return [{ name: "evenly" }, ...(has.worker ? [{ name: "allot" }] : [])];
      if (is("workers get allot")) {
        if (!has.worker && !did.some((d) => d.startsWith("cf deploy"))) throw new Error("No such Worker");
        const addresses = has.addresses ?? (has.worker ? ["allot.example.com"] : []);
        return {
          references: { domains: addresses.map((hostname) => ({ hostname })) },
          subdomain: { enabled: has.workersDev ?? false, url: "https://allot.sam.workers.dev" },
        };
      }
      if (is("workers deployments list --worker allot")) {
        return {
          deployments: [
            { created_on: "2026-12-01T00:00:00Z", versions: [{ version_id: "v-old" }] },
            { created_on: "2026-12-22T00:00:00Z", versions: [{ version_id: "v-new" }] },
          ],
        };
      }
      if (is("workers versions get v-new --worker allot"))
        return {
          bindings: [
            { type: "secret_text", name: "TOKEN_ENC_KEY" },
            ...(has.noBinding
              ? []
              : [{ type: "d1", name: "DB", database_id: `db-${(has.databases ?? []).indexOf(has.uses ?? "allot")}` }]),
          ],
        };
      if (is("workers secrets list")) return (has.secrets ?? []).map((name) => ({ name }));
      if (is("zones list")) return (has.domains ?? ["example.com"]).map((name) => ({ name }));
      if (is("zero-trust organization get")) {
        if (has.noZeroTrust) throw new Stop("Access isn't enabled.");
        return { auth_domain: "team.cloudflareaccess.com" };
      }
      if (is("zero-trust access applications list")) return has.applications ?? [];
      if (is("zero-trust identity-providers list"))
        return (has.signInMethods ?? ["onetimepin"]).map((type) => ({ type }));
      if (is("zero-trust identity-providers create")) return did.push("add email codes");
      if (is("zero-trust access applications create")) {
        const body = JSON.parse(args.at(-1)!) as {
          domain: string;
          policies: { decision: string; include: { email: { email: string } }[] }[];
        };
        did.push(
          `protect ${body.domain}: ${body.policies.map((p) => `${p.decision} ${p.include.map((i) => i.email.email).join(" ")}`).join()}`,
        );
        return { aud: "aud-new" };
      }
      if (is("r2 buckets list")) {
        if (has.buckets instanceof Error) throw has.buckets;
        return {
          buckets: [
            ...(has.buckets ?? []),
            ...(did.includes("create bucket allot-backups") ? ["allot-backups"] : []),
          ].map((name) => ({ name })),
        };
      }
      if (is("r2 buckets create --name")) return did.push(`create bucket ${args.at(-1)}`);
      if (is("r2 buckets lifecycle get allot-backups")) return { rules: has.rules ?? [] };
      if (is("r2 buckets lifecycle replace allot-backups --force")) {
        const { rules } = JSON.parse(args.at(-1)!) as { rules: { id: string }[] };
        return did.push(`set rules ${rules.map((r) => r.id).join(" ")}`);
      }
      if (is("d1 list")) return (has.databases ?? []).map((name, i) => ({ name, uuid: `db-${i}` }));
      if (is("d1 migrations list")) return (has.notApplied ?? []).map((name) => ({ name }));
      if (is("d1 query")) return [{ results: (has.tables ?? CURRENT).map((name) => ({ name })) }];
      if (is("d1 create --name allot")) {
        did.push("create database");
        return { uuid: "db-new" };
      }
      throw new Error(`Unexpected: cf ${command}`);
    },
    run(command, args, env) {
      if (args[0] === "auth") signedIn = true;
      did.push([command, ...args, ...(env ? [`(${Object.values(env).join(", ")})`] : [])].join(" "));
    },
    source: async () => ({ oldPackages: [], uncommitted: [], ci: { result: "passed" }, ...has.source }),
    ask: async () => {
      const answer = answers.shift();
      if (answer === undefined) throw new Error("Asked more than expected");
      return answer;
    },
    uploaded: () => has.uploaded ?? null,
    backupKey: async () => {
      did.push("make backup key");
      return "age1made";
    },
    say: (message) => said.push(message),
    withSecretsFile(secrets, use) {
      secretsFile = secrets;
      sent.push(secrets);
      use("secrets.json");
    },
  };
  return { tools, did, said, sent, secrets: () => secretsFile, unused: answers };
}

const DEPLOYED: Has = { worker: true, secrets: ALL_SECRETS, databases: ["allot"] };

describe("npm run deploy", () => {
  it("updates a deployed Allot without asking anything, leaving its address and Access alone", async () => {
    const { tools, did, secrets } = account({ ...DEPLOYED, databases: ["allot-old", "allot"] });
    await deploy(tools);
    expect(did).toEqual(["vite build (db-1)", "cf d1 migrations apply db-1", "cf deploy --prebuilt"]);
    expect(secrets()).toBeNull();
  });

  it("sets everything up the first time: sign-in, address, Access, database and secrets", async () => {
    const { tools, did, secrets, unused } = account({
      signedOut: true,
      signInMethods: ["cloudflare"],
      answers: ["https://Allot.example.com/", "y", "Sam@example.com, riley@example.com", "y", "y", "n"],
    });
    await deploy(tools);
    expect(did).toEqual([
      "cf auth login",
      "create database",
      "add email codes",
      "protect allot.example.com: allow sam@example.com riley@example.com",
      "vite build (db-new, allot.example.com)",
      "cf d1 migrations apply db-new",
      "cf deploy --prebuilt --secrets-file secrets.json",
    ]);
    expect(secrets()).toEqual({
      ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
      ACCESS_AUD: "aud-new",
      TOKEN_ENC_KEY: expect.any(String),
      PLAID_CLIENT_ID: "none",
      PLAID_SECRET: "none",
      BACKUP_PUBLIC_KEY: "none",
    });
    expect(Buffer.from(secrets()!["TOKEN_ENC_KEY"]!, "base64")).toHaveLength(32);
    expect(unused).toEqual([]);
  });

  it("sends only the secrets that aren't set, so the key for bank links is never replaced", async () => {
    const { tools, secrets } = account({
      ...DEPLOYED,
      secrets: ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "TOKEN_ENC_KEY"],
      answers: ["n"],
    });
    await deploy(tools);
    expect(secrets()).toEqual({ PLAID_CLIENT_ID: "none", PLAID_SECRET: "none", BACKUP_PUBLIC_KEY: "none" });
  });

  it("uses the Access application that's already on the address, not one for a path on it", async () => {
    const webhooks = {
      ...APP,
      name: "Webhooks",
      aud: "aud-0",
      domain: "allot.example.com/api/webhooks/plaid",
      self_hosted_domains: ["allot.example.com/api/webhooks/plaid"],
      policies: [{ decision: "bypass", include: [{ everyone: {} }] }],
    };
    const { tools, did, secrets } = account({
      applications: [webhooks, APP],
      answers: ["allot.example.com", "y", "n"],
    });
    await deploy(tools);
    expect(did.filter((d) => d.startsWith("protect"))).toEqual([]);
    expect(secrets()).toMatchObject({ ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud-1" });
  });

  it("checks Access again for a new address, even when the Worker has Access settings", async () => {
    const { tools, did, secrets } = account({
      ...DEPLOYED,
      addresses: [],
      applications: [APP],
      answers: ["allot.example.com"],
    });
    await deploy(tools);
    expect(did[0]).toBe("vite build (db-0, allot.example.com)");
    expect(secrets()).toEqual({ ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud-1" });
  });

  it("takes the tag of an Access application set up another way when Access setup is turned down", async () => {
    const wildcard = { ...APP, aud: "aud-2", domain: "*.example.com", self_hosted_domains: ["*.example.com"] };
    const { tools, did, secrets } = account({
      databases: ["allot"],
      applications: [wildcard],
      answers: ["allot.example.com", "n", " aud-2 ", "n"],
    });
    await deploy(tools);
    expect(did.filter((d) => d.startsWith("protect"))).toEqual([]);
    expect(secrets()).toMatchObject({ ACCESS_AUD: "aud-2" });
  });

  it("asks again for an address outside the account's domains, and for something that isn't an email", async () => {
    const { tools, did, said } = account({
      databases: ["allot"],
      answers: ["allot.notexample.com", "allot.example.com", "y", "sam", "sam@example.com", "y", "n"],
    });
    await deploy(tools);
    expect(did).toContain("protect allot.example.com: allow sam@example.com");
    expect(said.join("\n")).toContain("Yours: example.com");
    expect(said.join("\n")).toContain("Not an email: sam");
  });

  it("uses a free address without a domain: online only once Access protects it", async () => {
    const { tools, did, sent, unused } = account({ domains: [], answers: ["y", "n", "y", "sam@example.com", "y"] });
    await deploy(tools);
    expect(did).toEqual([
      "create database",
      "vite build (db-new)",
      "cf d1 migrations apply db-new",
      "cf deploy --prebuilt --secrets-file secrets.json",
      "protect allot.sam.workers.dev: allow sam@example.com",
      "vite build (db-new, allot.sam.workers.dev)",
      "cf d1 migrations apply db-new",
      "cf deploy --prebuilt --secrets-file secrets.json",
    ]);
    expect(Object.keys(sent[0]!).sort()).toEqual([...ALL_SECRETS].sort());
    // The key made the first time stays.
    expect(sent[1]).toEqual({ ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud-new" });
    expect(unused).toEqual([]);
  });

  it("carries on with a free address after stopping before Access was set up", async () => {
    const { tools, did, sent } = account({ ...DEPLOYED, addresses: [], answers: ["", "y", "sam@example.com", "y"] });
    await deploy(tools);
    expect(did.slice(0, 2)).toEqual([
      "protect allot.sam.workers.dev: allow sam@example.com",
      "vite build (db-0, allot.sam.workers.dev)",
    ]);
    expect(sent).toEqual([{ ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud-new" }]);
  });

  it("keeps a free address on in later deploys, without asking anything", async () => {
    const { tools, did, secrets } = account({ ...DEPLOYED, addresses: [], workersDev: true });
    await deploy(tools);
    expect(did).toEqual([
      "vite build (db-0, allot.sam.workers.dev)",
      "cf d1 migrations apply db-0",
      "cf deploy --prebuilt",
    ]);
    expect(secrets()).toBeNull();
  });

  describe("something that isn't committed or tested", () => {
    it.each<[string, Partial<Source>, string]>([
      ["there are changes that aren't committed", { uncommitted: ["src/a.ts", "migrations/b.sql"] }, "src/a.ts"],
      ["CI failed", { ci: { result: "failed", url: "https://github.com/run/1" } }, "https://github.com/run/1"],
      ["CI is still running", { ci: { result: "running" } }, "still checking"],
      ["CI never ran", { ci: { result: "none" } }, "hasn't checked"],
      ["GitHub can't be asked", { ci: { result: "unknown" } }, "Couldn't ask GitHub"],
    ])("asks before deploying when %s", async (_, source, message) => {
      const no = account({ ...DEPLOYED, signedOut: true, source, answers: [""] });
      await expect(deploy(no.tools)).rejects.toThrow("Nothing was deployed");
      expect(no.said.join("\n")).toContain(message);
      expect(no.did).toEqual([]);

      const yes = account({ ...DEPLOYED, source, answers: ["y"] });
      await deploy(yes.tools);
      expect(yes.did.at(-1)).toBe("cf deploy --prebuilt");
    });

    it("asks once about everything, and shows only the first few files", async () => {
      const uncommitted = ["1.ts", "2.ts", "3.ts", "4.ts", "5.ts", "6.ts", "7.ts"];
      const { tools, said, unused } = account({
        ...DEPLOYED,
        source: { uncommitted, ci: { result: "none" } },
        answers: ["y"],
      });
      await deploy(tools);
      expect(said[0]).toContain("5.ts and 2 more");
      expect(said[0]).toContain("CI hasn't checked");
      expect(unused).toEqual([]);
    });

    it("asks nothing when there's no CI to ask, as in a downloaded ZIP", async () => {
      const { tools, did } = account({ ...DEPLOYED, source: { ci: null } });
      await deploy(tools);
      expect(did.at(-1)).toBe("cf deploy --prebuilt");
    });
  });

  describe("another database", () => {
    const RESTORED = "allot-2026-12-27t1100z";
    const BOTH: Has = { ...DEPLOYED, databases: ["allot", RESTORED] };

    it("switches to a backup that was uploaded, with the key for its bank links", async () => {
      const { tools, did, said, secrets } = account({
        ...BOTH,
        uploaded: { checked: true, tokenKey: "the key" },
        answers: ["y"],
      });
      await deploy(tools, { database: RESTORED });
      expect(did).toEqual([
        "vite build (db-1)",
        "cf d1 migrations apply db-1",
        "cf deploy --prebuilt --secrets-file secrets.json",
      ]);
      expect(secrets()).toEqual({ TOKEN_ENC_KEY: "the key" });
      expect(said.at(-1)).toContain("npm run deploy -- --database allot");
      expect(said.join("\n")).not.toContain("the key");
    });

    it("stays on it in later deploys, and can go back", async () => {
      const later = account({ ...BOTH, uses: RESTORED });
      await deploy(later.tools);
      expect(later.did[0]).toBe("vite build (db-1)");
      expect(later.secrets()).toBeNull();

      const back = account({ ...BOTH, uses: RESTORED, answers: ["y"] });
      await deploy(back.tools, { database: "allot" });
      expect(back.did[0]).toBe("vite build (db-0)");
      expect(back.secrets()).toBeNull();
    });

    it("sets Allot up again on one when everything else is gone", async () => {
      const { tools, did, secrets } = account({
        databases: [RESTORED],
        applications: [APP],
        uploaded: { checked: true, tokenKey: "the key" },
        answers: ["allot.example.com", "n"],
      });
      await deploy(tools, { database: RESTORED });
      expect(did[0]).toBe("vite build (db-0, allot.example.com)");
      expect(secrets()).toMatchObject({ TOKEN_ENC_KEY: "the key" });
    });

    it.each<[string, Has, string, string]>([
      [
        "the answer is no",
        { ...BOTH, uploaded: { checked: true, tokenKey: "k" }, answers: ["n"] },
        RESTORED,
        "Nothing was deployed",
      ],
      [
        "the upload isn't finished",
        { ...BOTH, uploaded: { checked: false, tokenKey: "k" } },
        RESTORED,
        "isn't all there yet",
      ],
      ["it was uploaded from another computer", BOTH, RESTORED, "on the computer it was uploaded from"],
      ["there's no such database", BOTH, "allot-nope", "no Allot database named"],
    ])("changes nothing when %s", async (_, has, database, message) => {
      const { tools, did } = account(has);
      await expect(deploy(tools, { database })).rejects.toThrow(message);
      expect(did).toEqual([]);
    });

    it("doesn't go back to an old one by itself when the one in use is gone", async () => {
      const { tools, did } = account({ ...DEPLOYED, uses: RESTORED });
      await expect(deploy(tools)).rejects.toThrow("is gone");
      expect(did).toEqual([]);
    });
  });

  describe("weekly backups", () => {
    const WITHOUT = ALL_SECRETS.filter((name) => name !== "BACKUP_PUBLIC_KEY");

    it("makes the bucket, its one-year rule and a key pair, and says to save the private key", async () => {
      const { tools, did, said, secrets, unused } = account({
        ...DEPLOYED,
        secrets: WITHOUT,
        buckets: ["photos", "allot-backups-old"],
        rules: [{ id: "Default" }],
        answers: ["y", ""],
      });
      await deploy(tools);
      expect(did).toEqual([
        "make backup key",
        "create bucket allot-backups",
        "set rules Default allot-delete-after-a-year",
        "vite build (db-0, 1)",
        "cf d1 migrations apply db-0",
        "cf deploy --prebuilt --secrets-file secrets.json",
      ]);
      expect(secrets()).toEqual({ BACKUP_PUBLIC_KEY: "age1made" });
      expect(said.at(-1)).toContain("save the backups' private key");
      expect(unused).toEqual([]);
    });

    it("keeps them on in later deploys without asking or changing anything", async () => {
      const { tools, did, secrets } = account({
        ...DEPLOYED,
        buckets: ["allot-backups"],
        rules: [{ id: "allot-delete-after-a-year" }],
      });
      await deploy(tools);
      expect(did).toEqual(["vite build (db-0, 1)", "cf d1 migrations apply db-0", "cf deploy --prebuilt"]);
      expect(secrets()).toBeNull();
    });

    it("takes a public key, and refuses a private one or something else", async () => {
      const privateKey = await generateIdentity();
      const publicKey = await identityToRecipient(privateKey);
      const { tools, did, said, secrets } = account({
        ...DEPLOYED,
        secrets: WITHOUT,
        answers: ["y", "age1nope", privateKey, ` ${publicKey} `],
      });
      await deploy(tools);
      expect(secrets()).toEqual({ BACKUP_PUBLIC_KEY: publicKey });
      expect(did).not.toContain("make backup key");
      expect(said.join("\n")).toContain("That's the private key");
      expect(said.join("\n")).not.toContain(privateKey);
      expect(said.at(-1)).toContain("Deployed");
    });

    it("stays off once turned down, until asked for with --backups", async () => {
      const off = account(DEPLOYED);
      await deploy(off.tools);
      expect(off.did[0]).toBe("vite build (db-0)");
      expect(off.said.join("\n")).toContain("npm run deploy -- --backups");

      const on = account({ ...DEPLOYED, answers: [""] });
      await deploy(on.tools, { backups: true });
      expect(on.did).toContain("create bucket allot-backups");
      expect(on.secrets()).toEqual({ BACKUP_PUBLIC_KEY: "age1made" });
    });

    it("sends the key once when a free address needs two deploys", async () => {
      const { tools, did, sent } = account({ domains: [], answers: ["y", "y", "", "y", "sam@example.com", "y"] });
      await deploy(tools);
      expect(sent.map((s) => s["BACKUP_PUBLIC_KEY"])).toEqual(["age1made", undefined]);
      expect(did.filter((d) => d.startsWith("create bucket"))).toHaveLength(1);
      expect(did.filter((d) => d.startsWith("vite"))).toEqual([
        "vite build (db-new, 1)",
        "vite build (db-new, allot.sam.workers.dev, 1)",
      ]);
    });

    it("makes a key pair in a private file, once", async () => {
      const folder = mkdtempSync(join(tmpdir(), "allot-key-"));
      try {
        const path = join(folder, "private", "key.txt");
        const publicKey = await publicKeyOf(path);
        const file = readFileSync(path, "utf8");
        expect(await identityToRecipient(privateKeyIn(file))).toBe(publicKey);
        expect(statSync(path).mode & 0o777).toBe(0o600);
        expect(await publicKeyOf(path)).toBe(publicKey);
        expect(readFileSync(path, "utf8")).toBe(file);
        writeFileSync(path, "something else");
        await expect(publicKeyOf(path)).rejects.toThrow("no age private key");
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    });

    it("carries on without R2 once they're turned down", async () => {
      const { tools, did } = account({
        ...DEPLOYED,
        buckets: new Stop("[10042] Please enable R2 through the Cloudflare Dashboard."),
      });
      await deploy(tools);
      expect(did.at(-1)).toBe("cf deploy --prebuilt");
    });
  });

  it.each<[string, Has, string]>([
    ["Access is turned down", { answers: ["allot.example.com", "n", ""] }, "Allot needs Cloudflare Access"],
    ["the AUD tag isn't in the account", { answers: ["allot.example.com", "n", "nope"] }, "No Access application"],
    [
      "the emails aren't right",
      { answers: ["allot.example.com", "y", "sam@example.com", "n"] },
      "Allot isn't online yet",
    ],
    [
      "the database isn't to be created",
      { applications: [APP], answers: ["allot.example.com", "n"] },
      "Nothing was deployed",
    ],
    ["Zero Trust isn't on", { noZeroTrust: true, answers: ["allot.example.com"] }, "https://one.dash.cloudflare.com"],
    [
      "Zero Trust isn't on and there's no domain",
      { noZeroTrust: true, domains: [] },
      "https://one.dash.cloudflare.com",
    ],
    [
      "the Access application lets anyone in",
      {
        applications: [{ ...APP, policies: [{ decision: "allow", include: [{ everyone: {} }] }] }],
        answers: ["allot.example.com"],
      },
      "lets anyone in",
    ],
    [
      "backups are wanted but R2 isn't on",
      {
        ...DEPLOYED,
        secrets: ALL_SECRETS.slice(0, 5),
        buckets: new Stop("[10042] Please enable R2 through the Cloudflare Dashboard."),
        answers: ["y"],
      },
      "R2 isn't turned on",
    ],
    [
      "it can't tell whether backups are on",
      { ...DEPLOYED, buckets: new Stop("Authentication error") },
      "Authentication error",
    ],
    [
      "the database is from before the migrations became one",
      { ...DEPLOYED, tables: ["d1_migrations", "households", "plans", "users"] },
      "npx cf d1 delete db-0",
    ],
    ["packages are out of date", { ...DEPLOYED, source: { oldPackages: ["hono"] } }, "Run npm install"],
    [
      "the Access application was opened to anyone since the last deploy",
      {
        ...DEPLOYED,
        applications: [{ ...APP, policies: [{ decision: "allow", include: [{ everyone: {} }] }] }],
      },
      "lets anyone in",
    ],
    [
      "it can't tell which of several databases Allot uses",
      { ...DEPLOYED, databases: ["allot", "allot-2026-12-27t1100z"], noBinding: true },
      "didn't say which database",
    ],
  ])("changes nothing when %s", async (_, has, message) => {
    const { tools, did } = account(has);
    await expect(deploy(tools)).rejects.toThrow(message);
    expect(did).toEqual([]);
  });

  it("doesn't deploy when the migrations weren't applied", async () => {
    const { tools, did } = account({ ...DEPLOYED, notApplied: ["0001_more.sql"] });
    await expect(deploy(tools)).rejects.toThrow("isn't up to date");
    expect(did).not.toContain("cf deploy --prebuilt");
  });

  it("carries on with a new database that has no tables yet", async () => {
    const { tools, did } = account({ ...DEPLOYED, tables: [] });
    await deploy(tools);
    expect(did).toContain("cf d1 migrations apply db-0");
  });
});
