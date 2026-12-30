/**
 * Each kind of change is made through the API, and everything the app reads is read before and after it. Whatever
 * reads differently has to be among the areas the change's answer names, or the screen would keep showing old figures.
 */
import { parseResponse } from "hono/client";
import { beforeAll, describe, expect, it } from "vitest";
import { parseOfx } from "../../domain/bank/file";
import { DEFAULT_TIME_ZONE, monthOf, todayIn } from "../../domain/months";
import type { PlanArea } from "../../domain/planAreas";
import type * as s from "../../db/schema";
import { DEV_SEED, seedDevData } from "../devSeed";
import { api, db, planApi } from "../test/api";
import { affectedAreas } from "./affectedAreas";
import { updated } from "./changes";

const [{ id: planId }, { id: otherPlanId }] = DEV_SEED.plans;
const param = { planId };
const today = todayIn(DEFAULT_TIME_ZONE, Date.now());
const month = monthOf(today);
const year = { from: `${month.slice(0, 4)}-01-01`, to: `${month.slice(0, 4)}-12-31` };

let chequing: string;
let visa: string;
let group: string;
let groceries: string;
let dining: string;
let sharedCategoryId: string;

/** What each area reads, as text to compare. */
async function readAll(): Promise<Record<PlanArea, string>> {
  const register = (query: Record<string, string>) => parseResponse(planApi.transactions.$get({ param, query }));
  const settle = await parseResponse(planApi.settle.$get({ param }));
  const payees = await parseResponse(planApi.payees.$get({ param }));
  const read: Record<PlanArea, unknown> = {
    month: [
      await parseResponse(planApi.months[":month"].$get({ param: { planId, month } })),
      await parseResponse(planApi.months[":month"].$get({ param: { planId, month: "2099-01" } })),
    ],
    accounts: await parseResponse(planApi.accounts.$get({ param })),
    categories: await parseResponse(planApi.categories.$get({ param })),
    register: [
      await register({}),
      await register({ accountId: visa }),
      await register({ q: "groceries" }),
      await register({ q: "costco" }),
      await register({ shared: "to_share" }),
    ],
    approvals: await parseResponse(planApi.approvals.$get({ param, query: {} })),
    reconcile: await parseResponse(
      planApi.accounts[":accountId"].reconcile.$get({ param: { planId, accountId: chequing } }),
    ),
    payees,
    "payee-category": await Promise.all(
      payees.payees.map(async (p) => [
        p.id,
        await parseResponse(planApi.payees[":payeeId"].category.$get({ param: { planId, payeeId: p.id } })),
      ]),
    ),
    reports: [
      await parseResponse(planApi.reports.lookups.$get({ param })),
      await parseResponse(planApi.reports.spending.$get({ param, query: { ...year, mine: "true" } })),
      await parseResponse(planApi.reports.income.$get({ param, query: year })),
      await parseResponse(planApi.reports["net-worth"].$get({ param, query: year })),
      await parseResponse(planApi.reports.lines.$get({ param, query: { ...year, categoryId: groceries } })),
    ],
    scheduled: await parseResponse(planApi.scheduled.$get({ param })),
    settle: [
      settle,
      await parseResponse(planApi.settle.settlements.$get({ param, query: {} })),
      ...(await Promise.all(
        settle.tabs.map((t) =>
          parseResponse(planApi.settle.tabs[":tabId"].preview.$get({ param: { planId, tabId: t.id } })),
        ),
      )),
    ],
    "settle-count": await parseResponse(planApi.settle.count.$get({ param })),
    connections: await parseResponse(planApi.connections.$get({ param })),
    "link-providers": await parseResponse(planApi.connections.providers.$get({ param })),
  };
  return Object.fromEntries(Object.entries(read).map(([k, v]) => [k, JSON.stringify(v)])) as Record<PlanArea, string>;
}

interface Answer {
  activityId: string;
  affects?: PlanArea[] | null;
}

/** Makes a change, checks that it names every area that reads differently after it, and gives its answer. */
async function check<T extends Answer>(send: () => Promise<T>) {
  const before = await readAll();
  const answer = await send();
  const after = await readAll();
  const differ = (Object.keys(after) as PlanArea[]).filter((area) => after[area] !== before[area]);
  expect(differ.length, "the change shows somewhere").toBeGreaterThan(0);
  expect(answer.affects).toEqual(expect.arrayContaining(differ));
  return answer;
}

const spend = (payee: string, amount: number, categoryId: string | null = groceries) =>
  parseResponse(
    planApi.transactions.$post({
      param,
      json: { accountId: chequing, date: today, payee, lines: [{ categoryId, amount: -amount }] },
    }),
  );
const lineOf = async (transactionId: string) =>
  (await parseResponse(planApi.transactions.$get({ param, query: {} }))).transactions.find(
    (t) => t.id === transactionId,
  )!.lines[0]!.id;
const share = async (transactionId: string) =>
  parseResponse(planApi.shared.$post({ param, json: { lineIds: [await lineOf(transactionId)] } }));
const newCategory = async (name: string) =>
  (await parseResponse(planApi.categories.$post({ param, json: { groupId: group, name } }))).value.id;

/** One transaction in a bank's file, and importing some of them, which leaves them waiting to be approved. */
const inFile = (id: string, amount: string, name: string) =>
  `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${today.replaceAll("-", "")}<TRNAMT>${amount}<FITID>${id}<NAME>${name}</STMTTRN>`;
async function importFile(accountId: string, transactions: string[]) {
  const [found] = parseOfx(
    `OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>CAD
<BANKACCTFROM><BANKID>0004<ACCTID>${accountId}<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST>
${transactions.join("\n")}
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
    "CAD",
  );
  await parseResponse(
    planApi.import.file.$post({ param, json: { accountId, transactions: found!.file.transactions } }),
  );
}

beforeAll(async () => {
  await seedDevData(db);
  await parseResponse(api.sharing.pairs.$post({ json: { planAId: planId, planBId: otherPlanId } }));
  const made = await parseResponse(api.sharing.categories.$post({ json: { names: ["Food"] } }));
  sharedCategoryId = made.sharedCategories.find((c) => c.name === "Food")!.id;
  const account = async (plan: string, name: string, kind: "chequing" | "credit_card") =>
    (
      await parseResponse(
        planApi.accounts.$post({
          param: { planId: plan },
          json: { name, kind, startingBalance: 100000, date: `${month}-01` },
        }),
      )
    ).value.id;
  const { "settlement-account": settlementAccount } = api.sharing.plans[":planId"];
  chequing = await account(planId, "Chequing", "chequing");
  visa = await account(planId, "Visa", "credit_card");
  const theirAccount = await account(otherPlanId, "Chequing", "chequing");
  await parseResponse(settlementAccount.$put({ param, json: { accountId: chequing } }));
  await parseResponse(settlementAccount.$put({ param: { planId: otherPlanId }, json: { accountId: theirAccount } }));
  group = (await parseResponse(planApi.groups.$post({ param, json: { name: "Everyday" } }))).value.id;
  groceries = await newCategory("Groceries");
  dining = await newCategory("Dining out");
  const { mappings } = api.sharing.plans[":planId"];
  await parseResponse(mappings.$put({ param, json: { import: [{ categoryId: groceries, sharedCategoryId }] } }));
  const theirGroup = await parseResponse(
    planApi.groups.$post({ param: { planId: otherPlanId }, json: { name: "Everyday" } }),
  );
  const theirs = await parseResponse(
    planApi.categories.$post({
      param: { planId: otherPlanId },
      json: { groupId: theirGroup.value.id, name: "Groceries" },
    }),
  );
  await parseResponse(
    mappings.$put({
      param: { planId: otherPlanId },
      json: { import: [{ categoryId: theirs.value.id, sharedCategoryId }] },
    }),
  );
  // Something in every area to begin with.
  await spend("Costco", 4000);
  await share((await spend("Costco", 2500)).value.id);
});

describe("a change's answer names what it affects", () => {
  it("when money is assigned or moved, or a month's notes change: only the month", async () => {
    const assigned = await check(() =>
      parseResponse(
        planApi.months[":month"].assigned[":categoryId"].$put({
          param: { planId, month, categoryId: groceries },
          json: { amount: 5000 },
        }),
      ),
    );
    expect(assigned.affects).toEqual(["month"]);
    await check(() =>
      parseResponse(
        planApi.months[":month"].assigned.$post({
          param: { planId, month },
          json: { amounts: [{ categoryId: dining, amount: 3000 }] },
        }),
      ),
    );
    await check(() =>
      parseResponse(
        planApi.months[":month"].moves.$post({
          param: { planId, month },
          json: { fromCategoryId: groceries, toCategoryId: dining, amount: 700 },
        }),
      ),
    );
    const notes = await check(() =>
      parseResponse(planApi.months[":month"].notes.$put({ param: { planId, month }, json: { notes: "Save more" } })),
    );
    expect(notes.affects).toEqual(["month"]);
  });

  it("when a transaction is marked cleared: its account's figures and the registers", async () => {
    const { value } = await spend("Hydro", 6000);
    const cleared = await check(() =>
      parseResponse(
        planApi.transactions[":transactionId"].cleared.$put({
          param: { planId, transactionId: value.id },
          json: { cleared: true },
        }),
      ),
    );
    expect(cleared.affects?.toSorted()).toEqual(["accounts", "reconcile", "register"]);
  });

  it("when a transaction or a transfer is added, changed or deleted", async () => {
    const { value } = await check(() => spend("Earls", 3100, dining));
    const at = { planId, transactionId: value.id };
    const json = { accountId: visa, date: today, payee: "Earls", lines: [{ categoryId: groceries, amount: -3300 }] };
    await check(() => parseResponse(planApi.transactions[":transactionId"].$put({ param: at, json })));
    await check(() => parseResponse(planApi.transactions[":transactionId"].$delete({ param: at })));

    const transfer = { amount: 1000, date: today };
    const moved = await check(() =>
      parseResponse(
        planApi.transfers.$post({ param, json: { ...transfer, fromAccountId: chequing, toAccountId: visa } }),
      ),
    );
    const { transactions } = await parseResponse(planApi.transactions.$get({ param, query: {} }));
    const side = transactions.find((t) => t.transferAccountId === visa)!;
    expect(moved.activityId).toEqual(expect.any(String));
    await check(() =>
      parseResponse(
        planApi.transfers[":transactionId"].$put({
          param: { planId, transactionId: side.id },
          json: { ...transfer, amount: 1200 },
        }),
      ),
    );
  });

  it("when several transactions are changed at once", async () => {
    const ids = [(await spend("Costco", 1100)).value.id, (await spend("Costco", 1200)).value.id];
    const bulk = (change: { kind: "cleared"; cleared: true } | { kind: "categorise"; categoryId: string }) =>
      check(() => parseResponse(planApi.transactions.bulk.$post({ param, json: { transactionIds: ids, change } })));
    await bulk({ kind: "categorise", categoryId: dining });
    await bulk({ kind: "cleared", cleared: true });
    await check(() =>
      parseResponse(
        planApi.transactions.bulk.$post({
          param,
          json: { transactionIds: ids, change: { kind: "share", shared: true } },
        }),
      ),
    );
    await check(() =>
      parseResponse(
        planApi.transactions.bulk.$post({ param, json: { transactionIds: ids, change: { kind: "delete" } } }),
      ),
    );
  });

  it("when transactions are approved, with a category or as a transfer", async () => {
    await importFile(chequing, [inFile("1", "-42.17", "COSTCO"), inFile("2", "-77.00", "PAYMENT")]);
    await importFile(visa, [inFile("3", "77.00", "PAYMENT")]);
    const { transactions } = await parseResponse(planApi.approvals.$get({ param, query: {} }));
    const waiting = (amount: number) => transactions.find((t) => t.amount === amount)!.id;

    // One still waiting shows its mark in the list to approve.
    const row = { id: waiting(-4217), needsReview: true, cleared: "uncleared" } as s.Transaction;
    expect(affectedAreas([updated("transactions", row, { ...row, cleared: "cleared" })])).toContain("approvals");

    await check(() =>
      parseResponse(
        planApi.approvals.$post({ param, json: { items: [{ transactionId: waiting(-4217), categoryId: groceries }] } }),
      ),
    );
    await check(() =>
      parseResponse(
        planApi.approvals.transfers.$post({
          param,
          json: { transactionId: waiting(-7700), otherTransactionId: waiting(7700) },
        }),
      ),
    );
  });

  it("when a bank transaction's payee is renamed, and with it the others waiting and their shared items", async () => {
    await importFile(chequing, [inFile("4", "-18.25", "CORNER STORE"), inFile("5", "-23.75", "CORNER STORE")]);
    const waiting = async () =>
      (await parseResponse(planApi.approvals.$get({ param, query: {} }))).transactions.filter((t) =>
        [-1825, -2375].includes(t.amount),
      );
    const renamed = (await waiting()).find((t) => t.amount === -1825)!;
    const other = (await waiting()).find((t) => t.amount === -2375)!;
    await parseResponse(planApi.shared.$post({ param, json: { lineIds: [other.lines[0]!.id] } }));

    await check(() =>
      parseResponse(
        planApi.transactions[":transactionId"].$put({
          param: { planId, transactionId: renamed.id },
          json: {
            accountId: chequing,
            date: renamed.date,
            payee: "Sunny Market",
            lines: [{ id: renamed.lines[0]!.id, categoryId: null, amount: -1825 }],
          },
        }),
      ),
    );
    // It did reach the other one, and the name on its shared item.
    expect((await waiting()).map((t) => t.payee)).toEqual(["Sunny Market", "Sunny Market"]);
    const { toShare } = await parseResponse(planApi.settle.$get({ param }));
    expect(toShare.find((i) => i.lineId === other.lines[0]!.id)?.description).toBe("Sunny Market");
  });

  it("when an account is added, renamed, closed or moved", async () => {
    const { value } = await check(() =>
      parseResponse(
        planApi.accounts.$post({ param, json: { name: "Savings", kind: "savings", startingBalance: 500 } }),
      ),
    );
    const change = (json: { name?: string; closed?: boolean }) =>
      parseResponse(planApi.accounts[":accountId"].$patch({ param: { planId, accountId: chequing }, json }));
    await check(() => change({ name: "Main chequing" }));
    const empty = await parseResponse(
      planApi.accounts.$post({ param, json: { name: "Old card", kind: "credit_card", startingBalance: 0 } }),
    );
    await check(() =>
      parseResponse(
        planApi.accounts[":accountId"].$patch({
          param: { planId, accountId: empty.value.id },
          json: { closed: true },
        }),
      ),
    );
    // One a bank feeds, whose link then shows it feeding nothing.
    const linked = await parseResponse(
      planApi.connections.$post({ param, json: { provider: "fake", publicToken: "fake-public-rbc" } }),
    );
    const fed = await parseResponse(
      planApi.accounts.$post({ param, json: { name: "Old chequing", kind: "chequing", startingBalance: 0 } }),
    );
    await parseResponse(
      planApi.connections.accounts[":connectionAccountId"].feeds.$put({
        param: { planId, connectionAccountId: linked.accounts[0]!.connectionAccountId },
        json: { accountId: fed.value.id, activeFrom: today },
      }),
    );
    const closed = await check(() =>
      parseResponse(
        planApi.accounts[":accountId"].$patch({ param: { planId, accountId: fed.value.id }, json: { closed: true } }),
      ),
    );
    expect(closed.affects).toContain("connections");
    const { accounts } = await parseResponse(planApi.accounts.$get({ param }));
    const accountIds = accounts.map((a) => a.id);
    expect(accountIds).toContain(value.id);
    await check(() =>
      parseResponse(planApi["account-order"].$put({ param, json: { accountIds: accountIds.toReversed() } })),
    );
  });

  it("when groups and categories are added, changed, moved or deleted", async () => {
    const other = await check(() => parseResponse(planApi.groups.$post({ param, json: { name: "Yearly" } })));
    const at = { planId, groupId: other.value.id };
    await check(() => parseResponse(planApi.groups[":groupId"].$patch({ param: at, json: { name: "Once a year" } })));
    await check(() => parseResponse(planApi["group-order"].$put({ param, json: { groupIds: [at.groupId, group] } })));
    const added = await check(() =>
      parseResponse(planApi.categories.$post({ param, json: { groupId: group, name: "Takeout" } })),
    );
    const categoryId = added.value.id;
    await spend("Pizzeria", 2200, categoryId);
    const change = (id: string, json: { name?: string; hidden?: boolean; monthlyTarget?: number }) =>
      check(() => parseResponse(planApi.categories[":categoryId"].$patch({ param: { planId, categoryId: id }, json })));
    await change(groceries, { name: "Food at home" });
    await change(groceries, { name: "Groceries" });
    await change(categoryId, { monthlyTarget: 4000 });
    await change(categoryId, { hidden: true });
    await check(() =>
      parseResponse(
        planApi.categories[":categoryId"].$delete({ param: { planId, categoryId }, query: { moveTo: dining } }),
      ),
    );
    await check(() => parseResponse(planApi.groups[":groupId"].$delete({ param: at })));
  });

  it("when a scheduled transaction is added, changed, skipped, entered or deleted", async () => {
    const json = {
      accountId: chequing,
      frequency: "monthly" as const,
      date: `${Number(month.slice(0, 4)) + 1}-02-01`,
      payee: "Landlord",
      lines: [{ categoryId: dining, amount: -90000 }],
    };
    const { value } = await check(() => parseResponse(planApi.scheduled.$post({ param, json })));
    const at = { planId, scheduledId: value.id };
    const one = planApi.scheduled[":scheduledId"];
    await check(() => parseResponse(one.$put({ param: at, json: { ...json, payee: "New landlord" } })));
    const skipped = await check(() => parseResponse(one.skip.$post({ param: at })));
    expect(skipped.affects).toEqual(["scheduled"]);
    await check(() => parseResponse(one.enter.$post({ param: at })));
    await check(() => parseResponse(one.$delete({ param: at })));
  });

  it("when lines are shared, put on a tab and settled", async () => {
    const { value } = await spend("Costco", 5000);
    const lineIds = [await lineOf(value.id)];
    await check(() => parseResponse(planApi.shared.$post({ param, json: { lineIds } })));
    await check(() => parseResponse(planApi.shared.remove.$post({ param, json: { lineIds } })));
    await share(value.id);

    const view = () => parseResponse(planApi.settle.$get({ param }));
    const item = (await view()).toShare.find((i) => i.lineId === lineIds[0])!;
    await check(() =>
      parseResponse(
        planApi.shared[":itemId"].$patch({ param: { planId, itemId: item.id }, json: { payerShareBps: 2500 } }),
      ),
    );
    const tab = await check(() => parseResponse(planApi.settle.tabs.$post({ param, json: { name: "Trip" } })));
    const at = { planId, tabId: tab.value.id };
    await check(() =>
      parseResponse(planApi.settle.tabs[":tabId"].$patch({ param: at, json: { name: "Weekend trip" } })),
    );
    await check(() =>
      parseResponse(planApi.settle.move.$post({ param, json: { itemIds: [item.id], tabId: at.tabId } })),
    );
    const preview = await parseResponse(planApi.settle.tabs[":tabId"].preview.$get({ param: at }));
    await check(() =>
      parseResponse(planApi.settle.tabs[":tabId"].settle.$post({ param: at, json: { netA: preview.result.netA } })),
    );
  });

  it("and nothing in particular for a reconciliation, an undo or a redo, so everything is read again", async () => {
    const at = { planId, accountId: chequing };
    const { clearedBalance } = await parseResponse(planApi.accounts[":accountId"].reconcile.$get({ param: at }));
    const reconciled = await parseResponse(
      planApi.accounts[":accountId"].reconcile.$post({
        param: at,
        json: { balance: clearedBalance, clearedBalance },
      }),
    );
    expect(reconciled.affects).toBeNull();
    const { activityId } = await spend("Costco", 900);
    const undone = await parseResponse(planApi.activity[":activityId"].undo.$post({ param: { planId, activityId } }));
    expect(undone.affects).toBeNull();
    const redone = await parseResponse(planApi.activity[":activityId"].redo.$post({ param: { planId, activityId } }));
    expect(redone.affects).toBeNull();
  });
});
