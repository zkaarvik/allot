import { eq } from "drizzle-orm";
import { parseResponse } from "hono/client";
import { beforeAll, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { DEV_SEED, seedDevData } from "../devSeed";
import { api, db, planApi } from "../test/api";

const [samPlan, rileyPlan] = DEV_SEED.plans;
const planId = samPlan.id;
const param = { planId };

let accountId: string;
let groceries: string;
let sharedGroceries: string;
let tabId: string;

async function spend(amount: number, lines?: { categoryId: string | null; amount: number }[]) {
  const json = {
    accountId,
    date: "2026-12-10",
    payee: "Costco",
    lines: lines ?? [{ categoryId: groceries, amount: -amount }],
  };
  const made = await parseResponse(planApi.transactions.$post({ param, json }));
  return row(made.value.id);
}

async function row(transactionId: string) {
  const page = (await parseResponse(planApi.transactions.$get({ param, query: { accountId } }))).transactions;
  return page.find((t) => t.id === transactionId)!;
}

beforeAll(async () => {
  await seedDevData(db);
  const pair = await parseResponse(api.sharing.pairs.$post({ json: { planAId: samPlan.id, planBId: rileyPlan.id } }));
  await parseResponse(
    api.sharing.pairs[":pairId"].$put({
      param: { pairId: pair.pair.id },
      json: { usualSplitPlanId: samPlan.id, usualSplitBps: 6000 },
    }),
  );
  tabId = (await parseResponse(api.sharing.$get())).pairs[0]!.defaultTabId!;
  accountId = (
    await parseResponse(
      planApi.accounts.$post({
        param,
        json: { name: "Chequing", kind: "chequing", startingBalance: 100000, date: "2026-12-01" },
      }),
    )
  ).value.id;
  const group = await parseResponse(planApi.groups.$post({ param, json: { name: "Everyday" } }));
  groceries = (
    await parseResponse(planApi.categories.$post({ param, json: { groupId: group.value.id, name: "Groceries" } }))
  ).value.id;
  sharedGroceries = (await parseResponse(api.sharing.categories.$post({ json: { names: ["Groceries"] } })))
    .sharedCategories[0]!.id;
  await parseResponse(
    api.sharing.plans[":planId"].mappings.$put({
      param: { planId: samPlan.id },
      json: { import: [{ categoryId: groceries, sharedCategoryId: sharedGroceries }] },
    }),
  );
});

/** Puts an item on the default tab directly; the Settle up screen does this in step 4. */
async function putOnTab(itemId: string, tab: string | null = tabId) {
  await db.update(s.sharedItems).set({ tabId: tab }).where(eq(s.sharedItems.id, itemId));
}

describe("ticking a line as shared", () => {
  it("makes a To share item at the usual split, in the mapped shared category", async () => {
    const t = await spend(5000);
    const line = t.lines[0]!;
    expect(line.shared).toBeNull();
    const res = await planApi.shared.$post({ param, json: { lineIds: [line.id] } });
    expect(res.status).toBe(201);
    expect((await parseResponse(res)).summary).toBe("Marked $50.00 at Costco as shared");
    const after = (await row(t.id)).lines[0]!;
    expect(after.shared).toMatchObject({
      state: "to_share",
      sharedAmount: 5000,
      payerShareBps: 6000,
      sharedCategoryId: sharedGroceries,
    });
    // Ticking again changes nothing.
    expect((await parseResponse(planApi.shared.$post({ param, json: { lineIds: [line.id] } }))).value.shared).toBe(0);
  });

  it("shares part of a line, and refuses more than the whole", async () => {
    const t = await spend(10000);
    expect(
      await (await planApi.shared.$post({ param, json: { lineIds: [t.lines[0]!.id], sharedAmount: 12000 } })).json(),
    ).toMatchObject({ error: { code: "shared_amount_invalid" } });
    await parseResponse(
      planApi.shared.$post({ param, json: { lineIds: [t.lines[0]!.id], sharedAmount: 4000, payerShareBps: 0 } }),
    );
    expect((await row(t.id)).lines[0]!.shared).toMatchObject({ sharedAmount: 4000, payerShareBps: 0 });
  });

  it("shares a refund as a negative cost", async () => {
    const t = await spend(0, [{ categoryId: groceries, amount: 2240 }]);
    await parseResponse(planApi.shared.$post({ param, json: { lineIds: [t.lines[0]!.id] } }));
    expect((await row(t.id)).lines[0]!.shared).toMatchObject({ sharedAmount: -2240 });
  });

  it("refuses a transfer", async () => {
    const savings = (
      await parseResponse(
        planApi.accounts.$post({
          param,
          json: { name: "Savings", kind: "savings", startingBalance: 0, date: "2026-12-01" },
        }),
      )
    ).value.id;
    const transfer = await parseResponse(
      planApi.transfers.$post({
        param,
        json: { fromAccountId: accountId, toAccountId: savings, amount: 1000, date: "2026-12-10" },
      }),
    );
    const t = await row(transfer.value.from.id);
    expect(await (await planApi.shared.$post({ param, json: { lineIds: [t.lines[0]!.id] } })).json()).toMatchObject({
      error: { code: "is_transfer" },
    });
  });

  it("is undone like any other change", async () => {
    const t = await spend(1500);
    const res = await parseResponse(planApi.shared.$post({ param, json: { lineIds: [t.lines[0]!.id] } }));
    expect(
      (await planApi.activity[":activityId"].undo.$post({ param: { planId, activityId: res.activityId } })).status,
    ).toBe(200);
    expect((await row(t.id)).lines[0]!.shared).toBeNull();
  });
});

describe("sharing a transaction as it's added", () => {
  const add = (body: { accountId?: string; lines: { categoryId: string | null; amount: number }[] }) =>
    planApi.transactions.$post({
      param,
      json: { accountId, date: "2026-12-10", payee: "Costco", shared: true, ...body },
    });

  it("makes its lines To share in the same write, which one Undo takes back", async () => {
    const res = await add({
      lines: [
        { categoryId: groceries, amount: -4000 },
        { categoryId: null, amount: -1000 },
        { categoryId: null, amount: 0 },
      ],
    });
    expect(res.status).toBe(201);
    const made = await parseResponse(res);
    const lines = (await row(made.value.id)).lines;
    const shared = (amount: number) => lines.find((l) => l.amount === amount)!.shared;
    expect(shared(-4000)).toMatchObject({
      state: "to_share",
      sharedAmount: 4000,
      payerShareBps: 6000,
      sharedCategoryId: sharedGroceries,
    });
    expect(shared(-1000)).toMatchObject({ state: "to_share", sharedAmount: 1000, sharedCategoryId: null });
    // A line of zero has nothing to share.
    expect(shared(0)).toBeNull();

    expect(
      (await planApi.activity[":activityId"].undo.$post({ param: { planId, activityId: made.activityId } })).status,
    ).toBe(200);
    const left = await db.select().from(s.sharedItems).where(eq(s.sharedItems.lineId, lines[0]!.id));
    expect(left).toEqual([]);
  });

  it("refuses one in a tracking account, or of zero, and adds nothing", async () => {
    const house = (
      await parseResponse(
        planApi.accounts.$post({
          param,
          json: { name: "House", kind: "investment", onBudget: false, startingBalance: 0, date: "2026-12-01" },
        }),
      )
    ).value.id;
    expect(await (await add({ accountId: house, lines: [{ categoryId: null, amount: -1000 }] })).json()).toMatchObject({
      error: { code: "tracking_account" },
    });
    expect(await (await add({ lines: [{ categoryId: groceries, amount: 0 }] })).json()).toMatchObject({
      error: { code: "shared_amount_zero" },
    });
    const inHouse = (await parseResponse(planApi.transactions.$get({ param, query: { accountId: house } })))
      .transactions;
    expect(inHouse.filter((t) => t.payee === "Costco")).toEqual([]);
  });
});

describe("unticking and changing", () => {
  it("unticks a To share item, and refuses one on a tab or settled", async () => {
    const t = await spend(3000);
    const lineIds = [t.lines[0]!.id];
    await parseResponse(planApi.shared.$post({ param, json: { lineIds } }));
    const itemId = (await row(t.id)).lines[0]!.shared!.id;
    await putOnTab(itemId);
    expect(await (await planApi.shared.remove.$post({ param, json: { lineIds } })).json()).toMatchObject({
      error: { code: "shared_on_tab" },
    });
    await putOnTab(itemId, null);
    expect((await parseResponse(planApi.shared.remove.$post({ param, json: { lineIds } }))).value.unshared).toBe(1);
    expect((await row(t.id)).lines[0]!.shared).toBeNull();
  });

  it("changes the split and the shared part", async () => {
    const t = await spend(8000);
    await parseResponse(planApi.shared.$post({ param, json: { lineIds: [t.lines[0]!.id] } }));
    const itemId = (await row(t.id)).lines[0]!.shared!.id;
    const res = await parseResponse(
      planApi.shared[":itemId"].$patch({
        param: { planId, itemId },
        json: { payerShareBps: 5000, sharedAmount: 6000 },
      }),
    );
    expect(res.summary).toBe("Changed a shared $60.00 at Costco (50/50)");
    expect((await row(t.id)).lines[0]!.shared).toMatchObject({ sharedAmount: 6000, payerShareBps: 5000 });
  });

  it("filters the register by shared state", async () => {
    const t = await spend(4200);
    await parseResponse(planApi.shared.$post({ param, json: { lineIds: [t.lines[0]!.id] } }));
    await putOnTab((await row(t.id)).lines[0]!.shared!.id);
    const onTab = (await parseResponse(planApi.transactions.$get({ param, query: { shared: "on_tab" } }))).transactions;
    expect(onTab.map((x) => x.id)).toEqual([t.id]);
    const toShare = (await parseResponse(planApi.transactions.$get({ param, query: { shared: "to_share" } })))
      .transactions;
    expect(toShare.length).toBeGreaterThan(0);
    expect(toShare.every((x) => x.lines.some((l) => l.shared?.state === "to_share"))).toBe(true);
    expect(
      (await parseResponse(planApi.transactions.$get({ param, query: { shared: "settled" } }))).transactions,
    ).toEqual([]);
    await putOnTab((await row(t.id)).lines[0]!.shared!.id, null);
  });
});

describe("editing a shared transaction", () => {
  it("keeps the line and its item, following a new amount when the whole line is shared", async () => {
    const t = await spend(5000);
    await parseResponse(planApi.shared.$post({ param, json: { lineIds: [t.lines[0]!.id] } }));
    const edit = await planApi.transactions[":transactionId"].$put({
      param: { planId, transactionId: t.id },
      json: { accountId, date: "2026-12-11", payee: "Save-On", lines: [{ categoryId: groceries, amount: -6200 }] },
    });
    expect(edit.status).toBe(200);
    const after = await row(t.id);
    expect(after.lines[0]!.id).toBe(t.lines[0]!.id);
    expect(after.lines[0]!.shared).toMatchObject({ sharedAmount: 6200 });
    const item = await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, t.lines[0]!.id) });
    expect(item).toMatchObject({ date: "2026-12-11", description: "Save-On", originalAmount: 6200 });
  });

  it("keeps a partial share that still fits, and makes it whole when it doesn't", async () => {
    const t = await spend(10000);
    await parseResponse(planApi.shared.$post({ param, json: { lineIds: [t.lines[0]!.id], sharedAmount: 4000 } }));
    await parseResponse(
      planApi.transactions[":transactionId"].$put({
        param: { planId, transactionId: t.id },
        json: { accountId, date: "2026-12-10", lines: [{ id: t.lines[0]!.id, categoryId: groceries, amount: -9000 }] },
      }),
    );
    expect((await row(t.id)).lines[0]!.shared!.sharedAmount).toBe(4000);
    await parseResponse(
      planApi.transactions[":transactionId"].$put({
        param: { planId, transactionId: t.id },
        json: { accountId, date: "2026-12-10", lines: [{ id: t.lines[0]!.id, categoryId: groceries, amount: -3000 }] },
      }),
    );
    expect((await row(t.id)).lines[0]!.shared!.sharedAmount).toBe(3000);
  });

  it("drops a To share item with its split line, and refuses when it's on a tab", async () => {
    const t = await spend(0, [
      { categoryId: groceries, amount: -3000 },
      { categoryId: groceries, amount: -2000 },
    ]);
    const [first, second] = t.lines;
    await parseResponse(planApi.shared.$post({ param, json: { lineIds: [second!.id] } }));
    const itemId = (await row(t.id)).lines.find((l) => l.id === second!.id)!.shared!.id;
    await putOnTab(itemId);
    const refused = await planApi.transactions[":transactionId"].$put({
      param: { planId, transactionId: t.id },
      json: { accountId, date: "2026-12-10", lines: [{ id: first!.id, categoryId: groceries, amount: -5000 }] },
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "shared_on_tab" } });
    await putOnTab(itemId, null);
    const done = await planApi.transactions[":transactionId"].$put({
      param: { planId, transactionId: t.id },
      json: { accountId, date: "2026-12-10", lines: [{ id: first!.id, categoryId: groceries, amount: -5000 }] },
    });
    expect(done.status).toBe(200);
    expect(await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.id, itemId) })).toBeUndefined();
    // Undo puts the line and its item back.
    expect(
      (
        await planApi.activity[":activityId"].undo.$post({
          param: { planId, activityId: (await parseResponse(done)).activityId },
        })
      ).status,
    ).toBe(200);
    expect((await row(t.id)).lines.find((l) => l.id === second!.id)!.shared).toMatchObject({ state: "to_share" });
  });

  it("refuses to change a settled line's amount, but not its date", async () => {
    const t = await spend(2500);
    await parseResponse(planApi.shared.$post({ param, json: { lineIds: [t.lines[0]!.id] } }));
    const itemId = (await row(t.id)).lines[0]!.shared!.id;
    const pairId = (await parseResponse(api.sharing.$get())).pairs[0]!.id;
    const closed = "01JTESTCLOSEDTAB0000000000";
    await db
      .insert(s.tabs)
      .values({ id: closed, sharingPairId: pairId, name: "Old", status: "closed", closedAt: 1 })
      .onConflictDoNothing();
    await putOnTab(itemId, closed);
    const amount = await planApi.transactions[":transactionId"].$put({
      param: { planId, transactionId: t.id },
      json: { accountId, date: "2026-12-10", lines: [{ categoryId: groceries, amount: -2600 }] },
    });
    expect(await amount.json()).toMatchObject({ error: { code: "shared_settled" } });
    const date = await planApi.transactions[":transactionId"].$put({
      param: { planId, transactionId: t.id },
      json: { accountId, date: "2026-12-12", lines: [{ categoryId: groceries, amount: -2500 }] },
    });
    expect(date.status).toBe(200);
    expect(await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.id, itemId) })).toMatchObject({
      date: "2026-12-10",
    });
    expect(
      await (await planApi.transactions[":transactionId"].$delete({ param: { planId, transactionId: t.id } })).json(),
    ).toMatchObject({ error: { code: "shared_settled" } });
  });

  it("refuses to move to a tracking account until it's unticked", async () => {
    const house = (
      await parseResponse(
        planApi.accounts.$post({
          param,
          json: { name: "Cabin", kind: "investment", onBudget: false, startingBalance: 0, date: "2026-12-01" },
        }),
      )
    ).value.id;
    const t = await spend(5000);
    const lineIds = [t.lines[0]!.id];
    await parseResponse(planApi.shared.$post({ param, json: { lineIds } }));
    const itemId = (await row(t.id)).lines[0]!.shared!.id;
    const move = () =>
      planApi.transactions[":transactionId"].$put({
        param: { planId, transactionId: t.id },
        json: { accountId: house, date: "2026-12-10", payee: "Costco", lines: [{ categoryId: null, amount: -5000 }] },
      });
    expect(await (await move()).json()).toMatchObject({ error: { code: "tracking_account" } });
    await putOnTab(itemId);
    expect(await (await move()).json()).toMatchObject({ error: { code: "shared_on_tab" } });
    await putOnTab(itemId, null);
    // Still where it was, and still shared.
    expect((await row(t.id)).lines[0]!.shared).toMatchObject({ state: "to_share", sharedAmount: 5000 });

    await parseResponse(planApi.shared.remove.$post({ param, json: { lineIds } }));
    expect((await move()).status).toBe(200);
  });

  it("undo and redo refuse to move it to a tracking account until it's unticked", async () => {
    const cabin = (
      await parseResponse(
        planApi.accounts.$post({
          param,
          json: { name: "Cottage", kind: "investment", onBudget: false, startingBalance: 0, date: "2026-12-01" },
        }),
      )
    ).value.id;
    const t = await spend(5000);
    const lineIds = [t.lines[0]!.id];
    const share = () => parseResponse(planApi.shared.$post({ param, json: { lineIds } }));
    const untick = () => parseResponse(planApi.shared.remove.$post({ param, json: { lineIds } }));
    const moveTo = async (to: string, categoryId: string | null) =>
      (
        await parseResponse(
          planApi.transactions[":transactionId"].$put({
            param: { planId, transactionId: t.id },
            json: { accountId: to, date: "2026-12-10", payee: "Costco", lines: [{ categoryId, amount: -5000 }] },
          }),
        )
      ).activityId;
    const undo = (activityId: string) => planApi.activity[":activityId"].undo.$post({ param: { planId, activityId } });
    const redo = (activityId: string) => planApi.activity[":activityId"].redo.$post({ param: { planId, activityId } });
    const refusal = {
      error: {
        code: "tracking_account",
        message: "Cottage is a tracking account, so its transactions can't be shared. Untick shared first.",
      },
    };

    const out = await moveTo(cabin, null);
    await parseResponse(undo(out));
    await share();
    expect(await (await redo(out)).json()).toMatchObject(refusal);
    expect((await row(t.id)).lines[0]!.shared).toMatchObject({ state: "to_share" });
    await untick();
    await parseResponse(redo(out));

    const back = await moveTo(accountId, groceries);
    await share();
    const itemId = (await row(t.id)).lines[0]!.shared!.id;
    expect(await (await undo(back)).json()).toMatchObject(refusal);
    await putOnTab(itemId);
    expect(await (await undo(back)).json()).toMatchObject({ error: { code: "shared_on_tab" } });
    await putOnTab(itemId, null);
    expect((await row(t.id)).lines[0]!.shared).toMatchObject({ state: "to_share" });
    await untick();
    await parseResponse(undo(back));
    expect(await row(t.id)).toBeUndefined();
  });

  it("undo and redo refuse to share it again while it's in a tracking account", async () => {
    const shed = (
      await parseResponse(
        planApi.accounts.$post({
          param,
          json: { name: "Shed", kind: "investment", onBudget: false, startingBalance: 0, date: "2026-12-01" },
        }),
      )
    ).value.id;
    const t = await spend(5000);
    const lineIds = [t.lines[0]!.id];
    const moveTo = (to: string, categoryId: string | null) =>
      parseResponse(
        planApi.transactions[":transactionId"].$put({
          param: { planId, transactionId: t.id },
          json: { accountId: to, date: "2026-12-10", payee: "Costco", lines: [{ categoryId, amount: -5000 }] },
        }),
      );
    const undo = (activityId: string) => planApi.activity[":activityId"].undo.$post({ param: { planId, activityId } });
    const redo = (activityId: string) => planApi.activity[":activityId"].redo.$post({ param: { planId, activityId } });
    const item = () => db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, lineIds[0]!) });
    const refusal = {
      error: {
        code: "tracking_account",
        message: "Shed is a tracking account, so its transactions can't be shared.",
      },
    };

    const ticked = (await parseResponse(planApi.shared.$post({ param, json: { lineIds } }))).activityId;
    const unticked = (await parseResponse(planApi.shared.remove.$post({ param, json: { lineIds } }))).activityId;
    await moveTo(shed, null);
    expect(await (await undo(unticked)).json()).toMatchObject(refusal);
    expect(await item()).toBeUndefined();

    await moveTo(accountId, groceries);
    await parseResponse(undo(unticked));
    expect((await row(t.id)).lines[0]!.shared).toMatchObject({ state: "to_share" });

    await parseResponse(undo(ticked));
    await moveTo(shed, null);
    expect(await (await redo(ticked)).json()).toMatchObject(refusal);
    expect(await item()).toBeUndefined();

    await moveTo(accountId, groceries);
    await parseResponse(redo(ticked));
    expect((await row(t.id)).lines[0]!.shared).toMatchObject({ state: "to_share" });
  });

  it("deleting a transaction drops its To share item, and undo brings it back", async () => {
    const t = await spend(1200);
    await parseResponse(planApi.shared.$post({ param, json: { lineIds: [t.lines[0]!.id] } }));
    const res = await planApi.transactions[":transactionId"].$delete({ param: { planId, transactionId: t.id } });
    expect(res.status).toBe(200);
    expect(await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, t.lines[0]!.id) })).toBeUndefined();
    await parseResponse(
      planApi.activity[":activityId"].undo.$post({
        param: { planId, activityId: (await parseResponse(res)).activityId },
      }),
    );
    expect((await row(t.id)).lines[0]!.shared).toMatchObject({ state: "to_share" });
  });

  describe("once the transaction has changed", () => {
    const undo = (activityId: string) => planApi.activity[":activityId"].undo.$post({ param: { planId, activityId } });
    const redo = (activityId: string) => planApi.activity[":activityId"].redo.$post({ param: { planId, activityId } });
    const item = (lineId: string) => db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, lineId) });

    /** A $50.00 purchase that was shared and unticked, and how to change its amount. */
    async function unticked() {
      const t = await spend(5000);
      const lineIds = [t.lines[0]!.id];
      const tick = (await parseResponse(planApi.shared.$post({ param, json: { lineIds } }))).activityId;
      const untick = (await parseResponse(planApi.shared.remove.$post({ param, json: { lineIds } }))).activityId;
      const spendInstead = (amount: number) =>
        parseResponse(
          planApi.transactions[":transactionId"].$put({
            param: { planId, transactionId: t.id },
            json: {
              accountId,
              date: "2026-12-10",
              payee: "Costco",
              lines: [{ categoryId: groceries, amount: -amount }],
            },
          }),
        );
      return { id: t.id, lineId: lineIds[0]!, tick, untick, spendInstead };
    }

    it("undo and redo refuse to share its old amount", async () => {
      const t = await unticked();
      await t.spendInstead(2000);
      expect(await (await undo(t.untick)).json()).toMatchObject({ error: { code: "undo_conflict" } });
      expect(await item(t.lineId)).toBeUndefined();

      await t.spendInstead(5000);
      await parseResponse(undo(t.untick));
      expect(await item(t.lineId)).toMatchObject({ originalAmount: 5000 });

      await parseResponse(undo(t.tick));
      await t.spendInstead(2000);
      expect(await (await redo(t.tick)).json()).toMatchObject({ error: { code: "redo_conflict" } });
      expect(await item(t.lineId)).toBeUndefined();

      await t.spendInstead(5000);
      await parseResponse(redo(t.tick));
      expect(await item(t.lineId)).toMatchObject({ originalAmount: 5000 });
    });

    /** Changes its date, payee and category, but not its amount. */
    const edit = (transactionId: string, date: string, payee: string, categoryId: string) =>
      parseResponse(
        planApi.transactions[":transactionId"].$put({
          param: { planId, transactionId },
          json: { accountId, date, payee, lines: [{ categoryId, amount: -5000 }] },
        }),
      );

    /** Another category, matched to a shared category of its own. */
    async function matched(name: string) {
      const { groupId } = (await db.query.categories.findFirst({ where: eq(s.categories.id, groceries) }))!;
      const categoryId = (await parseResponse(planApi.categories.$post({ param, json: { groupId, name } }))).value.id;
      const made = await parseResponse(api.sharing.categories.$post({ json: { names: [name] } }));
      const sharedCategoryId = made.sharedCategories.find((c) => c.name === name)!.id;
      await db
        .insert(s.sharedCategoryMappings)
        .values({ planId, kind: "import", categoryId, sharedCategoryId, createdAt: 0, updatedAt: 0 });
      return { categoryId, sharedCategoryId };
    }

    it("undo and redo share it with its date, payee and category as they are now", async () => {
      const fun = await matched("Fun");
      const t = await unticked();
      const then = { date: "2026-12-10", description: "Costco", sharedCategoryId: sharedGroceries };
      const now = { date: "2026-12-12", description: "Cinema", sharedCategoryId: fun.sharedCategoryId };

      await edit(t.id, "2026-12-12", "Cinema", fun.categoryId);
      await parseResponse(undo(t.untick));
      expect(await item(t.lineId)).toMatchObject(now);
      // It can be redone and undone again, and follows a change made in between.
      await parseResponse(redo(t.untick));
      expect(await item(t.lineId)).toBeUndefined();
      await edit(t.id, "2026-12-10", "Costco", groceries);
      await parseResponse(undo(t.untick));
      expect(await item(t.lineId)).toMatchObject(then);

      const u = await unticked();
      await parseResponse(undo(u.untick));
      await parseResponse(undo(u.tick));
      await edit(u.id, "2026-12-12", "Cinema", fun.categoryId);
      await parseResponse(redo(u.tick));
      expect(await item(u.lineId)).toMatchObject(now);
      await parseResponse(undo(u.tick));
      expect(await item(u.lineId)).toBeUndefined();
    });

    it("undo follows each one's own category after unticking several at once", async () => {
      const pets = await matched("Pets");
      const two = [await spend(5000), await spend(5000)];
      const transactionIds = two.map((t) => t.id);
      const mark = (shared: boolean) =>
        parseResponse(
          planApi.transactions.bulk.$post({ param, json: { transactionIds, change: { kind: "share", shared } } }),
        );
      await mark(true);
      const { activityId } = await mark(false);
      await edit(two[0]!.id, "2026-12-10", "Costco", pets.categoryId);
      await parseResponse(undo(activityId));
      expect(await item(two[0]!.lines[0]!.id)).toMatchObject({ sharedCategoryId: pets.sharedCategoryId });
      expect(await item(two[1]!.lines[0]!.id)).toMatchObject({ sharedCategoryId: sharedGroceries });
    });

    it("undo keeps a shared category chosen by hand", async () => {
      const [gifts, travel] = [await matched("Gifts"), await matched("Travel")];
      const t = await spend(5000);
      const lineIds = [t.lines[0]!.id];
      await parseResponse(planApi.shared.$post({ param, json: { lineIds } }));
      const itemId = (await item(lineIds[0]!))!.id;
      await parseResponse(
        planApi.shared[":itemId"].$patch({
          param: { planId, itemId },
          json: { sharedCategoryId: gifts.sharedCategoryId },
        }),
      );
      const { activityId } = await parseResponse(planApi.shared.remove.$post({ param, json: { lineIds } }));
      await edit(t.id, "2026-12-12", "Costco", travel.categoryId);
      await parseResponse(undo(activityId));
      expect(await item(lineIds[0]!)).toMatchObject({ date: "2026-12-12", sharedCategoryId: gifts.sharedCategoryId });
    });

    it("undo refuses to share it while it's deleted", async () => {
      const t = await unticked();
      const gone = await parseResponse(
        planApi.transactions[":transactionId"].$delete({ param: { planId, transactionId: t.id } }),
      );
      expect(await (await undo(t.untick)).json()).toMatchObject({ error: { code: "undo_conflict" } });
      expect(await item(t.lineId)).toBeUndefined();

      await parseResponse(undo(gone.activityId));
      await parseResponse(undo(t.untick));
      expect(await item(t.lineId)).toMatchObject({ originalAmount: 5000 });
    });
  });
});
