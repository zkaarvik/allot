import { bindings, defineConfig, exports, triggers } from "cf/config";

/** The local database's ID. Local data lives in .cloudflare/state. */
export const LOCAL_D1_ID = "00000000-0000-4000-8000-000000000000";

/**
 * The production database's ID comes from ALLOT_D1_DATABASE_ID, which scripts/deploy.ts sets for its
 * build, so the repo holds nothing specific to one deployment. Without it, every tool uses the local database.
 */
const processEnv = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const d1DatabaseId = processEnv["ALLOT_D1_DATABASE_ID"] || LOCAL_D1_ID;

/**
 * The address to serve Allot at, set by scripts/deploy.ts: a domain's while the Worker has none, or its free
 * workers.dev one every time. Without it, a deploy leaves domains alone and turns workers.dev off.
 */
const address = processEnv["ALLOT_ADDRESS"];
const onWorkersDev = address?.endsWith(".workers.dev") ?? false;

/** Set by scripts/deploy.ts once the bucket is there. */
const backupsOn = processEnv["ALLOT_BACKUPS"] === "1";

/** What the dev server encrypts backups to, set by vite.config.ts. The tests have their own (vitest.config.ts). */
const devBackupPublicKey = processEnv["ALLOT_DEV_BACKUP_PUBLIC_KEY"] || "none";

/**
 * Cloudflare configuration for the Allot Worker (technical design §2).
 * Nothing in this file is specific to one household: the address and the
 * Cloudflare Access settings come from scripts/deploy.ts, not here (technical design §24).
 */
export default defineConfig((ctx) => ({
  worker: {
    name: "allot",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    // A path rather than a module import: the Worker's code uses the Env type generated from this
    // file, so importing the module here would make the types depend on themselves.
    entrypoint: "./src/worker/index.ts",
    // Static files are served without running the Worker; only /api/* runs our code.
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    },
    // Allot is only reachable at its one address, behind Cloudflare Access.
    ...(address && !onWorkersDev ? { domains: [address] } : {}),
    workersDev: onWorkersDev,
    previewUrls: false,
    observability: {
      enabled: true,
      redactQueryString: true,
      logs: { enabled: true, invocationLogs: true },
      traces: { enabled: true },
    },
    // Each bank sync is a Workflow instance, one durable step per page (technical design §9.3).
    exports: {
      // Finished ones are kept for 3 days at most on the free plan, and a deploy that asks for longer is refused.
      SyncConnection: exports.workflow({
        name: "allot-sync-connection",
        defaultRetention: { successRetention: "1 day", errorRetention: "3 days" },
      }),
      // A backup is a chain of these, one durable step per page (technical design §16).
      BackupDatabase: exports.workflow({
        name: "allot-backup-database",
        defaultRetention: { successRetention: "1 day", errorRetention: "3 days" },
      }),
    },
    // The daily sync of every bank link, at 4 a.m. Pacific (noon UTC; 5 a.m. in summer).
    // And the weekly backup, an hour before it on Sundays: BACKUP_CRON in src/domain/backupSchedule.ts, which a test compares.
    triggers: [triggers.scheduled({ schedule: "0 12 * * *" }), triggers.scheduled({ schedule: "0 11 * * SUN" })],
    env: {
      DB: bindings.d1({ name: "allot", id: d1DatabaseId }),
      // "development" turns on the dev picker and the /api/dev routes. Vite's dev server runs in
      // "development" mode and Vitest in "test"; builds and deploys run in "production".
      ENVIRONMENT: bindings.text(ctx.mode === "development" || ctx.mode === "test" ? "development" : "production"),
      // Cloudflare Access, set as secrets on the deployed Worker. Not used locally.
      ACCESS_TEAM_DOMAIN: bindings.secret(),
      ACCESS_AUD: bindings.secret(),
      // Encrypts bank access tokens at rest (technical design §9.4): 32 random bytes, base64.
      TOKEN_ENC_KEY: bindings.secret(),
      // Plaid (technical design §9.4): its keys, as secrets. "none" for either turns Plaid off, for a
      // deployment that has no keys yet (cf refuses to deploy while a declared secret isn't set).
      PLAID_CLIENT_ID: bindings.secret(),
      PLAID_SECRET: bindings.secret(),
      // Sandbox in development and tests, Production when deployed. The webhook and OAuth redirect
      // addresses come from the address Allot is served at.
      PLAID_ENV: bindings.text(ctx.mode === "development" || ctx.mode === "test" ? "sandbox" : "production"),
      // Encrypted backups (technical design §16): the public key they're encrypted to, "none" when they were
      // turned down, and the bucket, left out unless it's there, since a deploy fails without it.
      BACKUP_PUBLIC_KEY:
        ctx.mode === "development" || ctx.mode === "test" ? bindings.text(devBackupPublicKey) : bindings.secret(),
      ...(backupsOn || ctx.mode === "development" || ctx.mode === "test"
        ? { BACKUPS: bindings.r2({ name: "allot-backups" }) }
        : {}),
    },
  },
}));
