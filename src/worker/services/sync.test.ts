import { env } from "cloudflare:workers";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { DEV_SEED, seedDevData } from "../devSeed";
import { setFakeSwitch, setFakeToday } from "../providers/fake/state";
import type { SyncParams } from "../workflows/start";
import { workflowStarter } from "../workflows/start";
import {
  applySyncPage,
  completeLink,
  fetchSyncPage,
  finishSync,
  linkAccount,
  listConnections,
  requestSync,
  syncConnection,
  withoutOtherCurrencies,
} from "./connections";
import { accountList } from "../queries/lists";
import { createAccount } from "./accounts";
import { runDailySync } from "./dailySync";
import { cents } from "../../domain/money";

const db = drizzle(env.DB, { schema: s });
const developmentEnv: Env = { ...env, ENVIRONMENT: "development" };
const sam = DEV_SEED.users[0];
const now = Date.UTC(2026, 10, 2, 20);

let plan: s.Plan;

beforeEach(async () => {
  await seedDevData(db);
  const planId = ulid();
  await db
    .insert(s.plans)
    .values({ id: planId, householdId: DEV_SEED.household.id, name: "Test plan", personName: "Sam" });
  plan = (await db.query.plans.findFirst({ where: eq(s.plans.id, planId) }))!;
  await setFakeToday(env.DB, "2026-11-02");
});

/** Links the Fake RBC with its chequing feeding a new account. */
async function linkRbc() {
  const ctx = { env: developmentEnv, db, plan, userId: sam.id, now };
  const linked = await completeLink(ctx, "fake", { publicToken: "fake-public-rbc", institutionId: "rbc" });
  const user = (await db.query.users.findFirst({ where: eq(s.users.id, sam.id) }))!;
  const account = (
    await createAccount(
      { db, user, planId: plan.id, now },
      { name: "Chequing", kind: "chequing", startingBalance: cents(0), date: "2026-08-01" },
    )
  ).value;
  await linkAccount(ctx, linked.accounts[0]!.connectionAccountId, { accountId: account.id, activeFrom: "2026-08-02" });
  return { connectionId: linked.connectionId, accountId: account.id };
}

const syncCtx = { env: developmentEnv, db, userId: null, now };
/** Plaid set up, as in production with keys (the calls here never reach Plaid). */
const withPlaid: Env = { ...developmentEnv, PLAID_CLIENT_ID: "client", PLAID_SECRET: "secret" };
const bankRows = async (accountId: string) =>
  (
    await db.query.transactions.findMany({
      where: and(eq(s.transactions.accountId, accountId), isNotNull(s.transactions.connectionAccountId)),
    })
  ).length;

/** A stand-in for the Workflow binding: records instances, refuses an ID twice as Cloudflare does. */
function stubWorkflow() {
  const created: { id: string; params: SyncParams }[] = [];
  const workflow = {
    async create(options: { id: string; params: SyncParams }) {
      if (created.some((c) => c.id === options.id)) throw new Error(`instance.already_exists: ${options.id}`);
      created.push(options);
      return { id: options.id };
    },
  } as unknown as Workflow<SyncParams>;
  return { workflow, created };
}

describe("taking over from YNAB", () => {
  it("starts an account's first bank two weeks before YNAB's data ends, reading again what the link had passed over", async () => {
    const ctx = { env: developmentEnv, db, plan, userId: sam.id, now };
    const linked = await completeLink(ctx, "fake", { publicToken: "fake-public-rbc", institutionId: "rbc" });
    const [first, second] = linked.accounts as [(typeof linked.accounts)[number], (typeof linked.accounts)[number]];
    const user = (await db.query.users.findFirst({ where: eq(s.users.id, sam.id) }))!;
    const account = async (name: string) =>
      (
        await createAccount(
          { db, user, planId: plan.id, now },
          { name, kind: "chequing", startingBalance: cents(0), date: "2026-08-01" },
        )
      ).value.id;
    const chequing = await account("Chequing");
    const cash = await account("Cash");
    await db.update(s.accounts).set({ ynabId: "y-chq" }).where(eq(s.accounts.id, chequing));
    const bankFrom = async (id: string) => (await accountList(db, plan.id)).find((a) => a.id === id)!.bankFrom;
    expect(await bankFrom(chequing)).toBeNull();
    await db.insert(s.ynabImports).values({
      planId: plan.id,
      ynabPlanName: "Y",
      importedAt: now,
      importedBy: sam.id,
      figures: "{}",
      acceptedAt: now,
      acceptedBy: sam.id,
      cutOverDate: "2026-10-20",
    });
    expect(await bankFrom(chequing)).toBe("2026-10-06");
    expect(await bankFrom(cash)).toBeNull();

    // Synced while it fed nothing, so its transactions were passed over.
    await db.update(s.connections).set({ cursor: "somewhere" }).where(eq(s.connections.id, linked.connectionId));
    const cursor = async () =>
      (await db.query.connections.findFirst({ where: eq(s.connections.id, linked.connectionId) }))!.cursor;
    expect(
      await linkAccount(ctx, second.connectionAccountId, { accountId: cash, activeFrom: "2026-11-02" }),
    ).toMatchObject({ activeFrom: "2026-11-02" });
    expect(await cursor()).toBe("somewhere");
    expect(
      await linkAccount(ctx, first.connectionAccountId, { accountId: chequing, activeFrom: "2026-11-02" }),
    ).toMatchObject({ activeFrom: "2026-10-06" });
    expect(await cursor()).toBeNull();
    expect(await bankFrom(chequing)).toBeNull();

    // Every page: the first holds the oldest 100, which may all be from before the start.
    for (let hasMore = true; hasMore;) {
      const fetched = await fetchSyncPage(syncCtx, linked.connectionId);
      if (fetched.kind !== "page") throw new Error("No page.");
      ({ hasMore } = await applySyncPage(syncCtx, linked.connectionId, fetched));
    }
    const rows = await db.query.transactions.findMany({
      where: and(eq(s.transactions.accountId, chequing), isNotNull(s.transactions.connectionAccountId)),
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.date >= "2026-10-06")).toBe(true);
  });
});

describe("sync steps", () => {
  it("applies a fetched page once, even when the apply step runs again", async () => {
    const { connectionId, accountId } = await linkRbc();
    const fetched = await fetchSyncPage(syncCtx, connectionId);
    expect(fetched.kind).toBe("page");
    if (fetched.kind !== "page") return;
    expect(fetched.fromCursor).toBeNull();

    const first = await applySyncPage(syncCtx, connectionId, fetched);
    expect(first.applied?.inserted).toBeGreaterThan(0);
    const count = await bankRows(accountId);

    // The step tried again after it had already written: the cursor has moved, so nothing is applied.
    const again = await applySyncPage(syncCtx, connectionId, fetched);
    expect(again).toEqual({ applied: null, hasMore: true });
    expect(await bankRows(accountId)).toBe(count);

    // Fetching again carries on from the saved cursor.
    const next = await fetchSyncPage(syncCtx, connectionId);
    expect(next.kind === "page" && next.fromCursor).toBe(fetched.page.nextCursor);
    expect((await finishSync(syncCtx, connectionId)).status).toBe("ok");
  });

  it("syncs the Fake bank within the request even when the Workflow is there", async () => {
    const { connectionId } = await linkRbc();
    const { workflow, created } = stubWorkflow();
    const result = await requestSync(syncCtx, connectionId, workflow, "sync_now");
    expect(result).toMatchObject({ background: false, status: "ok" });
    expect(created).toHaveLength(0);
  });
});

describe("starting syncs", () => {
  it("starts one instance per connection per minute", async () => {
    const { workflow, created } = stubWorkflow();
    const starter = workflowStarter(workflow);
    expect(await starter.start("c1", "webhook")).toBe("started");
    expect(await starter.start("c1", "webhook")).toBe("already_started");
    expect(await starter.start("c2", "webhook")).toBe("started");
    expect(created.map((c) => c.params)).toEqual([
      { connectionId: "c1", reason: "webhook" },
      { connectionId: "c2", reason: "webhook" },
    ]);
  });

  it("the daily sync starts every real bank link that's ok, and nothing else", async () => {
    const rows = [
      ["plaid", "ok"],
      ["plaid", "login_required"],
      ["plaid", "paused"],
      ["plaid", "removed"],
      ["fake", "ok"],
      ["file", "ok"],
    ] as const;
    const ids: string[] = [];
    for (const [provider, status] of rows) {
      const id = ulid();
      ids.push(id);
      await db.insert(s.connections).values({
        id,
        planId: plan.id,
        provider,
        providerItemId: `item-${id}`,
        institutionName: "Bank",
        status,
        createdAt: now,
        updatedAt: now,
      });
    }
    const { workflow, created } = stubWorkflow();
    expect(await runDailySync(withPlaid, workflow)).toEqual({ started: 1, alreadyStarted: 0, failed: 0 });
    expect(created.map((c) => c.params.connectionId)).toEqual([ids[0]]);
    expect(created[0]!.params.reason).toBe("cron");

    // Without Plaid's keys nothing starts, even with Plaid links in the table.
    const none = stubWorkflow();
    expect(await runDailySync({ ...withPlaid, PLAID_CLIENT_ID: "none", PLAID_SECRET: "none" }, none.workflow)).toEqual({
      started: 0,
      alreadyStarted: 0,
      failed: 0,
    });
    expect(none.created).toHaveLength(0);
  });
});

describe("bank accounts in another currency", () => {
  /** Links the Fake Scotiabank with its U.S. dollar savings listed (it comes with "new accounts"). */
  async function linkTd() {
    const ctx = { env: developmentEnv, db, plan, userId: sam.id, now };
    const linked = await completeLink(ctx, "fake", { publicToken: "fake-public-scotia", institutionId: "scotia" });
    const connection = (await db.query.connections.findFirst({ where: eq(s.connections.id, linked.connectionId) }))!;
    await setFakeSwitch(env.DB, connection.providerItemId, "new_accounts", true);
    expect((await finishSync(syncCtx, linked.connectionId)).status).toBe("ok");
    const banks = (await listConnections(db, plan)).find((c) => c.id === linked.connectionId)!.accounts;
    const user = (await db.query.users.findFirst({ where: eq(s.users.id, sam.id) }))!;
    const newAccount = async (name: string) =>
      (
        await createAccount(
          { db, user, planId: plan.id, now },
          { name, kind: "chequing", startingBalance: cents(0), date: "2026-08-01" },
        )
      ).value.id;
    return { ctx, connectionId: linked.connectionId, banks, newAccount };
  }

  it("lists one with its currency and refuses to let it feed an account", async () => {
    const { ctx, banks, newAccount } = await linkTd();
    expect(banks.map((b) => [b.name, b.otherCurrency])).toEqual([
      ["Scotiabank Chequing", null],
      ["Scotiabank U.S. Savings", "USD"],
    ]);
    const usd = banks.find((b) => b.otherCurrency)!;
    await expect(
      linkAccount(ctx, usd.connectionAccountId, {
        accountId: await newAccount("U.S. savings"),
        activeFrom: "2026-08-02",
      }),
    ).rejects.toMatchObject({
      code: "other_currency",
      message: "Scotiabank U.S. Savings is in U.S. dollars. Allot can only follow bank accounts in Canadian dollars.",
    });
  });

  it("never applies its transactions, even when it already fed an account", async () => {
    const { ctx, connectionId, banks, newAccount } = await linkTd();
    const [chq, usd] = [banks.find((b) => !b.otherCurrency)!, banks.find((b) => b.otherCurrency)!];
    const chequing = await newAccount("Chequing");
    await linkAccount(ctx, chq.connectionAccountId, { accountId: chequing, activeFrom: "2026-08-02" });
    // Fed before Allot knew its currency, as a link made before this change would be.
    const usSavings = await newAccount("U.S. savings");
    await db.insert(s.accountSources).values({
      id: ulid(),
      accountId: usSavings,
      connectionAccountId: usd.connectionAccountId,
      activeFrom: "2026-08-02",
      createdAt: now,
      updatedAt: now,
    });

    const result = await syncConnection(syncCtx, connectionId);
    expect(result.status).toBe("ok");
    expect(await bankRows(chequing)).toBeGreaterThan(0);
    expect(await bankRows(usSavings)).toBe(0);
    expect(result.totals.ignored).toBeGreaterThan(0);
  });

  it("leaves out only what's in another currency, and transactions that don't say stay", () => {
    const t = (id: string, currency?: string) => ({
      providerTxnId: id,
      providerAccountId: "a",
      date: "2026-11-01",
      amount: -100,
      description: id,
      pending: false,
      ...(currency ? { currency } : {}),
    });
    const page = {
      added: [t("cad", "CAD"), t("usd", "USD"), t("unsaid")],
      modified: [t("eur", "EUR")],
      removed: [{ providerTxnId: "gone" }],
      nextCursor: "n",
      hasMore: false,
    };
    const { page: kept, left } = withoutOtherCurrencies(page, "CAD");
    expect(left).toBe(2);
    expect(kept.added.map((x) => x.providerTxnId)).toEqual(["cad", "unsaid"]);
    expect(kept.modified).toEqual([]);
    expect(kept.removed).toEqual(page.removed);
    expect(kept.nextCursor).toBe("n");
  });
});

describe("the same login linked twice", () => {
  const ctx = () => ({ env: developmentEnv, db, plan, userId: sam.id, now });
  const link = (masks: string[]) =>
    completeLink(ctx(), "fake", { publicToken: "fake-public-rbc", institutionId: "rbc", accountMasks: masks });

  it("refuses a second link with an account already linked, before anything is exchanged", async () => {
    // Earlier tests leave RBC links in the household: start from none.
    await db.update(s.connections).set({ status: "removed" });
    await link(["4021", "7710"]);
    const before = (await db.query.connections.findMany()).length;
    await expect(link(["7710"])).rejects.toMatchObject({
      code: "connection_exists",
      message:
        "RBC is already linked, with the account ending 7710. If it stopped syncing, use Sign in again on Bank links instead of linking it again.",
    });
    expect((await db.query.connections.findMany()).length).toBe(before);
  });

  it("allows the same bank with other accounts, and a bank whose link was removed", async () => {
    await db.update(s.connections).set({ status: "removed" });
    const first = await link(["4021"]);
    await expect(link(["9999"])).resolves.toMatchObject({ institutionName: "RBC" });
    await db.update(s.connections).set({ status: "removed" }).where(eq(s.connections.id, first.connectionId));
    // Without masks (the Fake dialog) there's nothing to compare, so it links.
    await expect(
      completeLink(ctx(), "fake", { publicToken: "fake-public-rbc", institutionId: "rbc" }),
    ).resolves.toBeDefined();
    await expect(link(["4021", "7710"])).rejects.toMatchObject({ code: "connection_exists" });
  });
});

describe("changing which account a bank account feeds, from an earlier date", () => {
  const bankIds = async (accountId: string) =>
    (
      await db.query.transactions.findMany({
        where: and(
          eq(s.transactions.accountId, accountId),
          isNotNull(s.transactions.connectionAccountId),
          isNull(s.transactions.deletedAt),
        ),
      })
    ).map((t) => ({ id: t.id, externalId: t.externalId!, date: t.date }));

  async function newAccount(name: string) {
    const user = (await db.query.users.findFirst({ where: eq(s.users.id, sam.id) }))!;
    const input = { name, kind: "chequing" as const, startingBalance: cents(0), date: "2026-08-01" };
    return (await createAccount({ db, user, planId: plan.id, now }, input)).value.id;
  }

  it("brings in what was passed over while it fed nothing", async () => {
    const { connectionId } = await linkRbc();
    await syncConnection(syncCtx, connectionId);
    const ctx = { env: developmentEnv, db, plan, userId: sam.id, now };
    const unused = (await listConnections(db, plan)).flatMap((c) => c.accounts).find((a) => a.accountId === null)!;
    const savings = await newAccount("Savings");

    await linkAccount(ctx, unused.connectionAccountId, { accountId: savings, activeFrom: "2026-10-01" });
    await syncConnection(syncCtx, connectionId);
    const rows = await bankIds(savings);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.date >= "2026-10-01")).toBe(true);
  });

  it("keeps what the old account has there, and brings in what was deleted from it", async () => {
    const { connectionId, accountId } = await linkRbc();
    await syncConnection(syncCtx, connectionId);
    const ctx = { env: developmentEnv, db, plan, userId: sam.id, now };
    const source = (await db.query.accountSources.findFirst({ where: eq(s.accountSources.accountId, accountId) }))!;
    const before = await bankIds(accountId);
    const gone = before.find((t) => t.date >= "2026-10-15")!;
    await db.update(s.transactions).set({ deletedAt: now }).where(eq(s.transactions.id, gone.id));

    const other = await newAccount("Other");
    await linkAccount(ctx, source.connectionAccountId, { accountId: other, activeFrom: "2026-10-01" });
    await syncConnection(syncCtx, connectionId);
    expect(await bankIds(accountId)).toHaveLength(before.length - 1);
    expect((await bankIds(other)).map((t) => t.externalId)).toEqual([gone.externalId]);
  });

  it("doesn't have the bank send everything again when it starts today", async () => {
    const { connectionId, accountId } = await linkRbc();
    await syncConnection(syncCtx, connectionId);
    const ctx = { env: developmentEnv, db, plan, userId: sam.id, now };
    const source = (await db.query.accountSources.findFirst({ where: eq(s.accountSources.accountId, accountId) }))!;
    await linkAccount(ctx, source.connectionAccountId, {
      accountId: await newAccount("Other"),
      activeFrom: "2026-11-02",
    });
    const link = await db.query.connections.findFirst({ where: eq(s.connections.id, connectionId) });
    expect(link!.cursor).not.toBeNull();
  });
});
