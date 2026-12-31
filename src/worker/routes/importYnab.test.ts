import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { type InferRequestType, parseResponse } from "hono/client";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { monthOf, DEFAULT_TIME_ZONE, todayIn } from "../../domain/months";
import {
  expectedCounts,
  finishBody,
  IMPORT_ROWS_PER_DAY,
  type UploadRequest,
  uploadRequests,
} from "../../domain/ynab/batches";
import { readFigures } from "../../domain/ynab/figuresText";
import { mapYnabPlan, type MappedPlan } from "../../domain/ynab/map";
import { allotFigures, differenceKey, needsNote, verifyImport } from "../../domain/ynab/verify";
import { ynabTestPlan } from "../../domain/ynab/testPlan";
import { DEV_SEED, seedDevData } from "../devSeed";
import { clearForImport, CLEAR_TRANSACTIONS, finishClearing, startImport } from "../services/importYnab";
import { rebuildStatements } from "../services/totals";
import { api, db, planApi, sam, sendUploadRequest } from "../test/api";

let planId: string;

const ynabImport = planApi.import.ynab;
type StartOptions = Partial<InferRequestType<typeof ynabImport.start.$post>["json"]>;
type Finish = InferRequestType<typeof ynabImport.finish.$post>["json"];

function mapped(): MappedPlan {
  const result = mapYnabPlan(ynabTestPlan(), { planId, currency: "CAD" });
  if (!result.ok) throw new Error(result.errors.map((e) => e.code).join(", "));
  return result.plan;
}

const thisMonth = () => monthOf(todayIn(DEFAULT_TIME_ZONE, Date.now()));
const requestsOf = (plan: MappedPlan) => uploadRequests(plan, thisMonth());

/** Starts an import and clears the plan, ready for the first request. Answers the upload's ID. */
async function start(plan: MappedPlan, options: StartOptions = {}) {
  const uploadId = ulid();
  await parseResponse(
    ynabImport.start.$post({
      param: { planId },
      json: { uploadId, ynabPlanName: "Test", total: requestsOf(plan).length, ...options },
    }),
  );
  await clear(uploadId);
  return uploadId;
}

async function clear(uploadId: string) {
  for (;;) {
    const { position } = await parseResponse(ynabImport.clear.$post({ param: { planId }, json: { uploadId } }));
    if (position !== 0) return position;
  }
}

const send = (uploadId: string, position: number, request: Pick<UploadRequest, "path" | "body">) =>
  sendUploadRequest(planId, uploadId, position, request);

/** Sends every request, answering each response; stops at the first that's refused. */
async function upload(plan: MappedPlan, uploadId: string) {
  const responses = [];
  for (const [index, request] of requestsOf(plan).entries())
    responses.push(await parseResponse(send(uploadId, index + 1, request)));
  return responses;
}

const finish = (plan: MappedPlan, uploadId: string, json: Finish = finishBody(plan, 1)) =>
  ynabImport.finish.$post({
    param: { planId },
    query: { upload: uploadId, position: String(requestsOf(plan).length + 1) },
    json,
  });

async function importAll(plan = mapped(), options: StartOptions = {}) {
  const uploadId = await start(plan, options);
  await upload(plan, uploadId);
  return finish(plan, uploadId);
}

/** The report as the browser works it out. */
async function report() {
  const { accounts, categories, status } = await parseResponse(ynabImport.report.$get({ param: { planId } }));
  const { revision, ynab, allot } = readFigures(
    await parseResponse(ynabImport.report.figures.$get({ param: { planId } })),
  );
  return { accounts, categories, status, revision, allot, report: verifyImport(ynab, accounts, allot) };
}

/** Sends the requests before the first transactions, answering the position they go in. */
async function uploadUntilTransactions(plan: MappedPlan, uploadId: string) {
  const requests = requestsOf(plan);
  const first = requests.findIndex((r) => r.path === "transactions");
  for (const [index, r] of requests.slice(0, first).entries())
    expect((await send(uploadId, index + 1, r)).status).toBe(200);
  return first + 1;
}

beforeEach(async () => {
  await seedDevData(db);
  await db.delete(s.importUsage);
  planId = ulid();
  await db
    .insert(s.plans)
    .values({ id: planId, householdId: DEV_SEED.household.id, name: "Test plan", personName: "Sam" });
});

describe("the YNAB import upload", () => {
  it("brings a whole plan in and rebuilds its totals to match the import worked out in memory", async () => {
    const plan = mapped();
    const res = await importAll(plan);
    expect(res.status).toBe(200);
    const finished = await parseResponse(res);
    expect(finished.counts).toEqual(expectedCounts(plan));
    expect(finished.summary).toBe(`Imported ${plan.transactions.length} transactions in 3 accounts from YNAB`);
    expect(finished.rowsWritten).toBeGreaterThan(0);

    // The stored totals equal a rebuild from scratch.
    expect(await rebuildStatements(db, planId, monthOf(todayIn(DEFAULT_TIME_ZONE, Date.now())))).toEqual([]);

    // What's stored equals the import worked out in memory, which `verifyImport` checks against YNAB
    // (importYnab.real.test.ts runs it on the real plans).
    const ours = allotFigures(plan);
    const accounts = (await parseResponse(planApi.accounts.$get({ param: { planId } }))).accounts;
    expect(accounts.map((a) => ({ accountId: a.id, balance: a.balance, cleared: a.clearedBalance }))).toEqual(
      expect.arrayContaining(ours.accounts),
    );
    expect(accounts).toHaveLength(ours.accounts.length);
    const stored = await db.select().from(s.categoryMonths).where(eq(s.categoryMonths.planId, planId));
    const key = (r: { month: string; categoryId: string }) => `${r.month}|${r.categoryId}`;
    const storedByKey = new Map(stored.map((r) => [key(r), r]));
    for (const o of ours.categoryMonths) {
      const row = storedByKey.get(key(o));
      expect({
        key: key(o),
        assigned: row?.assigned ?? 0,
        activity: row?.activity ?? 0,
        available: row?.available ?? 0,
      }).toEqual({
        key: key(o),
        assigned: o.assigned,
        activity: o.activity,
        available: o.available,
      });
    }
    expect(stored.length).toBeGreaterThan(0);

    // Scheduled transactions keep their lines.
    const lines = await db
      .select()
      .from(s.scheduledTransactionLines)
      .where(eq(s.scheduledTransactionLines.planId, planId));
    expect(lines.map((l) => l.amount)).toEqual(plan.scheduled.flatMap((t) => t.lines.map((l) => l.amount)));

    const entry = await db.query.activityLog.findFirst({ where: eq(s.activityLog.id, finished.activityId) });
    expect(entry).toMatchObject({ action: "import.ynab", undoable: false });
  });

  it("stores a request once, however often it's sent, and refuses one that comes too early", async () => {
    const plan = mapped();
    const uploadId = await start(plan);
    const requests = requestsOf(plan);
    const early = await send(uploadId, 2, requests[1]!);
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ error: { code: "import_out_of_order", details: { position: 1 } } });

    const first = await upload(plan, uploadId);
    expect(first.every((r) => r.rowsWritten > 0)).toBe(true);
    const again = await upload(plan, uploadId);
    expect(again.every((r) => r.rowsWritten === 0 && r.position === requests.length + 1)).toBe(true);
    expect((await finish(plan, uploadId)).status).toBe(200);
  });

  it("stops at the day's limit, keeps its place, and carries on the next day", async () => {
    const plan = mapped();
    const uploadId = await start(plan);
    const requests = requestsOf(plan);
    expect((await parseResponse(send(uploadId, 1, requests[0]!))).position).toBe(2);

    const today = new Date().toISOString().slice(0, 10);
    const used = (await db.query.importUsage.findFirst({ where: eq(s.importUsage.day, today) }))?.rowsWritten ?? 0;
    expect(used).toBeGreaterThan(0);
    await db.update(s.importUsage).set({ rowsWritten: IMPORT_ROWS_PER_DAY }).where(eq(s.importUsage.day, today));
    const paused = await send(uploadId, 2, requests[1]!);
    expect(paused.status).toBe(409);
    const { error } = (await paused.json()) as unknown as { error: { code: string; details: { resumesAt: number } } };
    expect(error.code).toBe("import_paused");
    expect(new Date(error.details.resumesAt).toISOString()).toMatch(/T00:00:00.000Z$/);
    expect(error.details.resumesAt).toBeGreaterThan(Date.now());

    const status = await parseResponse(ynabImport.$get({ param: { planId } }));
    expect(status).toMatchObject({
      import: null,
      upload: { uploadId, ynabPlanName: "Test", position: 2, total: requests.length, startedBy: "Sam" },
      allowance: { used: IMPORT_ROWS_PER_DAY },
    });

    // The next day has a count of its own.
    await db.delete(s.importUsage);
    const began = Date.now() - 86_400_000;
    await db.update(s.ynabUploads).set({ startedAt: began }).where(eq(s.ynabUploads.planId, planId));
    await upload(plan, uploadId);
    expect((await finish(plan, uploadId)).status).toBe(200);
    // Dated from when YNAB's data was read, so the cut-over date doesn't leave out the days it took.
    expect((await parseResponse(ynabImport.$get({ param: { planId } }))).import!.importedAt).toBe(began);
    expect((await parseResponse(ynabImport.$get({ param: { planId } }))).upload).toBeNull();
  });

  it("carries on past the day's limit when it's turned off, still counting, and stops again when it's turned on", async () => {
    const plan = mapped();
    const uploadId = await start(plan);
    const requests = requestsOf(plan);
    const today = new Date().toISOString().slice(0, 10);
    await db.update(s.importUsage).set({ rowsWritten: IMPORT_ROWS_PER_DAY }).where(eq(s.importUsage.day, today));
    const household = eq(s.households.id, DEV_SEED.household.id);
    try {
      await db.update(s.households).set({ importDailyLimit: false }).where(household);
      expect((await send(uploadId, 1, requests[0]!)).status).toBe(200);
      const { allowance } = await parseResponse(ynabImport.$get({ param: { planId } }));
      expect(allowance.limit).toBeNull();
      expect(allowance.used).toBeGreaterThan(IMPORT_ROWS_PER_DAY);

      await db.update(s.households).set({ importDailyLimit: true }).where(household);
      expect(await (await send(uploadId, 2, requests[1]!)).json()).toMatchObject({ error: { code: "import_paused" } });
    } finally {
      await db.update(s.households).set({ importDailyLimit: true }).where(household);
    }
  });

  it("refuses other changes to the plan until it finishes, and says so in the plan list", async () => {
    const plan = mapped();
    const importing = async () => (await parseResponse(api.me.$get())).plans.find((p) => p.id === planId)!.importing;
    const uploadId = await start(plan);
    expect(await importing()).toBe(true);
    const refused = await planApi.groups.$post({ param: { planId }, json: { name: "Everyday" } });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "import_unfinished" } });
    await upload(plan, uploadId);
    await finish(plan, uploadId);
    expect(await importing()).toBe(false);
    expect((await planApi.groups.$post({ param: { planId }, json: { name: "Everyday" } })).status).toBe(201);
  });

  it("lets a new import take over from an unfinished one", async () => {
    const plan = mapped();
    const old = await start(plan);
    await upload(plan, old);
    const requests = requestsOf(plan);
    const next = await start(plan);
    expect(await db.select().from(s.transactions).where(eq(s.transactions.planId, planId))).toEqual([]);
    const replaced = await send(old, 1, requests[0]!);
    expect(replaced.status).toBe(409);
    expect(await replaced.json()).toMatchObject({ error: { code: "import_replaced" } });
    await upload(plan, next);
    expect((await finish(plan, next)).status).toBe(200);
  });

  it("stops an unfinished import by clearing the plan", async () => {
    const plan = mapped();
    await upload(plan, await start(plan));
    const uploadId = ulid();
    expect(
      (await ynabImport.start.$post({ param: { planId }, json: { uploadId, ynabPlanName: "Test", total: 0 } })).status,
    ).toBe(200);
    expect(await clear(uploadId)).toBeNull();
    expect(await parseResponse(ynabImport.$get({ param: { planId } }))).toMatchObject({ import: null, upload: null });
    expect((await parseResponse(planApi.accounts.$get({ param: { planId } }))).accounts).toEqual([]);
    expect((await planApi.groups.$post({ param: { planId }, json: { name: "Everyday" } })).status).toBe(201);
  });

  it("finishes emptying a plan by itself once the day's limit allows, and leaves a waiting import alone", async () => {
    const plan = mapped();
    const waiting = await start(plan);
    await upload(plan, waiting);
    const unfinished = async () => (await parseResponse(ynabImport.$get({ param: { planId } }))).upload?.uploadId;
    expect(await finishClearing(env)).toEqual({ emptied: 0, waiting: 0, failed: 0 });
    expect(await unfinished()).toBe(waiting);

    // Stopped with the day's rows used up: deleting has to wait as well.
    const today = new Date().toISOString().slice(0, 10);
    await db.update(s.importUsage).set({ rowsWritten: IMPORT_ROWS_PER_DAY }).where(eq(s.importUsage.day, today));
    const uploadId = ulid();
    await parseResponse(
      ynabImport.start.$post({ param: { planId }, json: { uploadId, ynabPlanName: "Test", total: 0 } }),
    );
    expect(await finishClearing(env)).toEqual({ emptied: 0, waiting: 1, failed: 0 });
    expect(await unfinished()).toBe(uploadId);

    expect(await finishClearing(env, Date.now() + 86_400_000)).toEqual({ emptied: 1, waiting: 0, failed: 0 });
    expect(await unfinished()).toBeUndefined();
    expect((await parseResponse(planApi.accounts.$get({ param: { planId } }))).accounts).toEqual([]);
  });

  it("clears a long history a part at a time", async () => {
    const plan = await db.query.plans.findFirst({ where: eq(s.plans.id, planId) });
    const user = await db.query.users.findFirst({ where: eq(s.users.id, sam.id) });
    const ctx = { db, plan: plan!, user: user! };
    const accountId = ulid();
    await db
      .insert(s.accounts)
      .values({ id: accountId, planId, name: "Chequing", kind: "chequing", onBudget: true, ynabId: "a" });
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO transactions (id, plan_id, account_id, date, amount, source) SELECT ? || i, ?, ?, '2026-01-01', 1, 'ynab' FROM n`,
    )
      .bind(CLEAR_TRANSACTIONS + 5, planId, planId, accountId)
      .run();
    const uploadId = ulid();
    await startImport(ctx, { uploadId, ynabPlanName: "Test", total: 3 });
    const left = async () =>
      (await db.select({ id: s.transactions.id }).from(s.transactions).where(eq(s.transactions.planId, planId))).length;
    expect((await clearForImport(ctx, uploadId)).position).toBe(0);
    expect(await left()).toBe(5);
    expect((await clearForImport(ctx, uploadId)).position).toBe(0);
    expect((await clearForImport(ctx, uploadId)).position).toBe(1);
  });

  it("won't finish when the monthly totals don't add up to the transactions", async () => {
    const plan = mapped();
    const uploadId = await start(plan);
    await upload(plan, uploadId);
    const [row] = await db.select().from(s.categoryMonths).where(eq(s.categoryMonths.planId, planId)).limit(1);
    const where = and(
      eq(s.categoryMonths.planId, planId),
      eq(s.categoryMonths.month, row!.month),
      eq(s.categoryMonths.categoryId, row!.categoryId),
    );
    await db
      .update(s.categoryMonths)
      .set({ activity: row!.activity + 1 })
      .where(where);
    const refused = await finish(plan, uploadId);
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: { code: "import_totals" } });
    await db.update(s.categoryMonths).set({ activity: row!.activity }).where(where);
    expect((await finish(plan, uploadId)).status).toBe(200);
  });

  it("asks before replacing what the plan already holds, then clears it", async () => {
    const chequing = (
      await parseResponse(
        planApi.accounts.$post({
          param: { planId },
          json: { name: "Chequing", kind: "chequing", startingBalance: 10_000 },
        }),
      )
    ).value.id;
    const { activityId } = await parseResponse(planApi.groups.$post({ param: { planId }, json: { name: "Everyday" } }));

    const begin = (more: StartOptions = {}) =>
      ynabImport.start.$post({
        param: { planId },
        json: { uploadId: ulid(), ynabPlanName: "Test", total: 5, ...more },
      });
    const refused = await begin();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      error: { code: "plan_has_own_data", details: { accounts: 1, transactions: 1, categories: 0 } },
    });
    expect(await parseResponse(ynabImport["own-data"].$get({ param: { planId } }))).toMatchObject({
      accounts: 1,
      transactions: 1,
    });

    await start(mapped(), { replaceOwnData: true });
    expect(await db.select().from(s.categoryGroups).where(eq(s.categoryGroups.planId, planId))).toEqual([]);
    expect(await db.query.accounts.findFirst({ where: eq(s.accounts.id, chequing) })).toBeUndefined();
    // Earlier changes stay listed, but can't be undone: what they'd put back is gone.
    expect(await db.query.activityLog.findFirst({ where: eq(s.activityLog.id, activityId) })).toMatchObject({
      undoable: false,
    });
  });

  it("keeps bank connections when replacing the plan, and unlinks the accounts they fed", async () => {
    const chequing = (
      await parseResponse(
        planApi.accounts.$post({ param: { planId }, json: { name: "Chequing", kind: "chequing", startingBalance: 0 } }),
      )
    ).value.id;
    const connectionId = ulid();
    const connectionAccountId = ulid();
    await db.insert(s.connections).values({
      id: connectionId,
      planId,
      provider: "fake",
      providerItemId: `item-${connectionId}`,
      institutionName: "TD",
    });
    await db
      .insert(s.connectionAccounts)
      .values({ id: connectionAccountId, connectionId, providerAccountId: "chq", name: "Scotiabank Chequing" });
    await db
      .insert(s.accountSources)
      .values({ id: ulid(), accountId: chequing, connectionAccountId, activeFrom: "2026-12-01" });

    await start(mapped(), { replaceOwnData: true });
    expect(
      await db.query.accountSources.findFirst({ where: eq(s.accountSources.accountId, chequing) }),
    ).toBeUndefined();
    expect(
      await db.query.connectionAccounts.findFirst({ where: eq(s.connectionAccounts.id, connectionAccountId) }),
    ).toBeDefined();
  });

  it("refuses rows that point at another plan's accounts", async () => {
    // Plan A holds a whole import.
    const planA = mapped();
    expect((await importAll(planA)).status).toBe(200);

    // Plan B gets its own accounts, categories and payees, then is sent plan A's transactions.
    planId = ulid();
    await db
      .insert(s.plans)
      .values({ id: planId, householdId: DEV_SEED.household.id, name: "Second plan", personName: "Sam" });
    const planB = mapped();
    const uploadId = await start(planB);
    const at = await uploadUntilTransactions(planB, uploadId);
    const fromA = requestsOf(planA).find((r) => r.path === "transactions")!;
    const res = await send(uploadId, at, fromA);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { code: "import_missing_row" } });
    expect(await db.select().from(s.transactions).where(eq(s.transactions.planId, planId))).toEqual([]);
  });

  it("refuses a transaction whose lines don't add up", async () => {
    const plan = mapped();
    const uploadId = await start(plan);
    const at = await uploadUntilTransactions(plan, uploadId);
    const request = structuredClone(requestsOf(plan).find((r) => r.path === "transactions")!);
    const [first] = request.body.transactions as { lines: { amount: number }[] }[];
    first!.lines[0]!.amount += 1;
    const res = await send(uploadId, at, request);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { code: "import_lines_total" } });
    expect(await db.select().from(s.transactions).where(eq(s.transactions.planId, planId))).toEqual([]);
  });

  it("won't finish until everything has arrived and every transfer has its other side", async () => {
    const plan = mapped();
    const uploadId = await start(plan);
    await upload(plan, uploadId);
    const expected = expectedCounts(plan);

    const short = await finish(plan, uploadId, {
      ...finishBody(plan, 1),
      expected: { ...expected, transactions: expected.transactions + 1 },
    });
    expect(short.status).toBe(422);
    expect(await short.json()).toMatchObject({
      error: {
        code: "import_incomplete",
        details: { transactions: { expected: expected.transactions + 1, stored: expected.transactions } },
      },
    });

    // Take one side of a transfer away.
    const transfer = plan.transactions.find((t) => t.transferTransactionId);
    if (!transfer) throw new Error("The test plan has a transfer.");
    await db.delete(s.transactionLines).where(eq(s.transactionLines.transactionId, transfer.id));
    await db.delete(s.transactions).where(and(eq(s.transactions.planId, planId), eq(s.transactions.id, transfer.id)));
    const lines = plan.lines.filter((l) => l.transactionId === transfer.id).length;
    const unpaired = await finish(plan, uploadId, {
      ...finishBody(plan, 1),
      expected: { ...expected, transactions: expected.transactions - 1, lines: expected.lines - lines },
    });
    expect(unpaired.status).toBe(422);
    expect(await unpaired.json()).toMatchObject({ error: { code: "import_transfer_unpaired" } });
  });
});

describe("the YNAB import report", () => {
  it("compares Allot's figures with YNAB's, lists the transactions behind a difference, and stops following", async () => {
    const plan = mapped();
    expect(await parseResponse(ynabImport.$get({ param: { planId } }))).toMatchObject({ import: null, upload: null });
    expect((await importAll(plan)).status).toBe(200);
    expect((await parseResponse(ynabImport.$get({ param: { planId } }))).import).toMatchObject({
      ynabPlanName: "Test",
      acceptedAt: null,
      importedBy: "Sam",
    });

    // The test plan's YNAB balance for Chequing is made up: $1,890.00 where its transactions add up to $1,870.00.
    const found = await report();
    const chequing = plan.accounts.find((a) => a.name === "Chequing")!.id;
    expect(found.report.ok).toBe(false);
    expect(found.report.differences).toContainEqual({
      kind: "account",
      accountId: chequing,
      field: "balance",
      ours: 187_000,
      ynab: 189_000,
    });
    expect(found.accounts.find((a) => a.id === chequing)!.name).toBe("Chequing");
    const keys = found.report.differences.filter(needsNote).map(differenceKey);
    expect(keys).toContain(`account:${chequing}:balance`);

    const groceries = plan.categories.find((c) => c.name === "Groceries")!.id;
    const lines = await parseResponse(
      ynabImport.report.transactions.$get({ param: { planId }, query: { month: "2026-11", categoryId: groceries } }),
    );
    expect(lines.lines.length).toBeGreaterThan(0);
    expect(lines.lines.every((l) => l.category === "Groceries")).toBe(true);

    // The figures that differ stay as they are, and the day of the last update is where YNAB's data ends.
    const stop = (revision = found.revision) =>
      ynabImport.stop.$post({ param: { planId }, json: { revision, differences: keys.length } });
    // Not after a change to the plan, which the figures compared don't have.
    const early = await stop(found.revision - 1);
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ error: { code: "import_changed" } });
    const stopped = await parseResponse(stop());
    expect(stopped.status).toMatchObject({
      acceptedBy: "Sam",
      cutOverDate: todayIn(DEFAULT_TIME_ZONE, stopped.status!.updatedAt),
    });
    expect(stopped.summary).toMatch(/^Stopped following YNAB, with \d+ figures? different from YNAB's$/);
    expect((await stop()).status).toBe(409);

    // A new import starts over, unaccepted.
    expect((await importAll(plan)).status).toBe(200);
    expect((await parseResponse(ynabImport.$get({ param: { planId } }))).import).toMatchObject({
      acceptedAt: null,
      cutOverDate: null,
    });
  });

  it("lists a transfer to a tracking account with no category behind a month's difference, but not a card payment", async () => {
    const plan = mapped();
    expect((await importAll(plan)).status).toBe(200);
    const accountOf = new Map(plan.transactions.map((t) => [t.id, t.accountId]));
    const [chequing, visa, tracking] = [
      plan.accounts.find((a) => a.name === "Chequing")!.id,
      plan.accounts.find((a) => a.onBudget && a.kind === "credit_card")!.id,
      plan.accounts.find((a) => !a.onBudget)!.id,
    ];
    const transferTo = (accountId: string) =>
      plan.transactions.find(
        (t) =>
          t.accountId === chequing && t.transferTransactionId && accountOf.get(t.transferTransactionId) === accountId,
      )!;
    const [invested, payment] = [transferTo(tracking), transferTo(visa)];
    await db
      .update(s.transactionLines)
      .set({ categoryId: null })
      .where(eq(s.transactionLines.transactionId, invested.id));

    const behind = async (date: string) =>
      (
        await parseResponse(
          ynabImport.report.transactions.$get({ param: { planId }, query: { month: date.slice(0, 7) } }),
        )
      ).lines.map((l) => l.transactionId);
    expect(await behind(invested.date)).toContain(invested.id);
    expect(await behind(invested.date)).not.toContain(invested.transferTransactionId);
    expect(await behind(payment.date)).not.toContain(payment.id);
  });

  it("answers 404 for a plan with no import", async () => {
    const refused = await ynabImport.report.$get({ param: { planId } });
    expect(refused.status).toBe(404);
    expect(await refused.json()).toMatchObject({ error: { code: "import_not_found" } });
    expect((await ynabImport.report.figures.$get({ param: { planId } })).status).toBe(404);
    expect((await ynabImport.stop.$post({ param: { planId }, json: { revision: 0, differences: 0 } })).status).toBe(
      404,
    );
  });
});
