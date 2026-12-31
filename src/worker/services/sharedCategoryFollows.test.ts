import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { db, NOW, sharingSetup, TODAY, txn } from "../test/bankPlan";
import { approvals } from "../queries/approvals";
import { approve } from "./approvals";
import { applyBankPage } from "./bankSync";
import { bulkEdit } from "./bulk";
import { deleteCategory } from "./categories";
import { shareLines, updateSharedItem } from "./sharedItems";
import { createTransaction, updateTransaction } from "./transactions";
import { undoActivity } from "./undo";

/** Groceries and Dining out each matched to a shared category, a category with no match, and a shared one nothing matches. */
async function matched() {
  const base = await sharingSetup();
  const { householdId } = (await db.query.plans.findFirst({ where: eq(s.plans.id, base.planId) }))!;
  const { groupId } = (await db.query.categories.findFirst({ where: eq(s.categories.id, base.groceries) }))!;
  const [sharedDining, sharedTrips, unmatched] = [ulid(), ulid(), ulid()];
  await db.batch([
    db.insert(s.sharedCategories).values({ id: sharedDining, householdId, name: "Dining out" }),
    db.insert(s.sharedCategories).values({ id: sharedTrips, householdId, name: "Trips" }),
    db
      .insert(s.sharedCategoryMappings)
      .values({ planId: base.planId, kind: "import", categoryId: base.dining, sharedCategoryId: sharedDining }),
    db.insert(s.categories).values({ id: unmatched, planId: base.planId, groupId, name: "Hobbies" }),
  ]);

  const itemOn = async (lineId: string) =>
    (await db.query.sharedItems.findFirst({ where: eq(s.sharedItems.lineId, lineId) }))!;

  return {
    ...base,
    sharedDining,
    sharedTrips,
    unmatched,
    itemOn,
    /** Adds a transaction with this category and shares it. */
    shared: async (categoryId: string | null) => {
      const lines = [{ categoryId, amount: cents(-4000) }];
      const added = await createTransaction(base.ctx, { accountId: base.chequing, date: TODAY, lines, shared: true });
      const id = added.value.id;
      const line = (await db.query.transactionLines.findFirst({ where: eq(s.transactionLines.transactionId, id) }))!;
      return {
        lineId: line.id,
        id,
        sharedCategory: async () => (await itemOn(line.id)).sharedCategoryId,
        /** Changes its category in the form. */
        recategorise: (to: string | null) =>
          updateTransaction(base.ctx, id, {
            accountId: base.chequing,
            date: TODAY,
            lines: [{ id: line.id, categoryId: to, amount: cents(-4000) }],
          }),
        putOnTab: async (status: "open" | "closed") => {
          const tabId = ulid();
          await db.insert(s.tabs).values({ id: tabId, sharingPairId: base.pairId, name: "Trip", status });
          await db.update(s.sharedItems).set({ tabId }).where(eq(s.sharedItems.lineId, line.id));
        },
      };
    },
  };
}

describe("the shared category of a line whose category changes", () => {
  it("is filled in when the transaction is approved with a category, and Undo empties it", async () => {
    const { ctx, planId, groceries, sharedGroceries, sync, itemOn } = await matched();
    await applyBankPage(sync, { added: [txn("a")], nextCursor: "c1" });
    const [waiting] = (await approvals(db, planId, { today: TODAY })).transactions;
    const lineId = waiting!.lines[0]!.id;
    await shareLines(ctx, { lineIds: [lineId] });
    expect((await itemOn(lineId)).sharedCategoryId).toBeNull();

    const { activityId } = await approve(ctx, [{ transactionId: waiting!.id, categoryId: groceries }]);
    expect((await itemOn(lineId)).sharedCategoryId).toBe(sharedGroceries);
    await undoActivity({ db, user: ctx.user, now: NOW }, activityId);
    expect((await itemOn(lineId)).sharedCategoryId).toBeNull();
  });

  it("follows a change in the form, and empties for a category with no match", async () => {
    const { groceries, sharedGroceries, dining, sharedDining, unmatched, shared } = await matched();
    const t = await shared(null);
    expect(await t.sharedCategory()).toBeNull();
    await t.recategorise(groceries);
    expect(await t.sharedCategory()).toBe(sharedGroceries);
    await t.recategorise(dining);
    expect(await t.sharedCategory()).toBe(sharedDining);
    await t.recategorise(unmatched);
    expect(await t.sharedCategory()).toBeNull();
  });

  it("follows when several are recategorized at once, except one chosen by hand", async () => {
    const { ctx, groceries, dining, sharedDining, sharedTrips, itemOn, shared } = await matched();
    const [empty, old, byHand] = [await shared(null), await shared(groceries), await shared(groceries)];
    await updateSharedItem(ctx, (await itemOn(byHand.lineId)).id, { sharedCategoryId: sharedTrips });
    await bulkEdit(ctx, {
      transactionIds: [empty.id, old.id, byHand.id],
      change: { kind: "categorise", categoryId: dining },
    });
    expect(await empty.sharedCategory()).toBe(sharedDining);
    expect(await old.sharedCategory()).toBe(sharedDining);
    expect(await byHand.sharedCategory()).toBe(sharedTrips);
    await byHand.recategorise(groceries);
    expect(await byHand.sharedCategory()).toBe(sharedTrips);
  });

  it("follows on an open tab but never empties there, and stays once settled", async () => {
    const { groceries, sharedGroceries, dining, sharedDining, unmatched, shared } = await matched();
    const open = await shared(groceries);
    await open.putOnTab("open");
    await open.recategorise(dining);
    expect(await open.sharedCategory()).toBe(sharedDining);
    await open.recategorise(unmatched);
    expect(await open.sharedCategory()).toBe(sharedDining);

    const settled = await shared(groceries);
    await settled.putOnTab("closed");
    await settled.recategorise(dining);
    expect(await settled.sharedCategory()).toBe(sharedGroceries);
  });

  it("follows when its category is merged into another, and Undo puts it back", async () => {
    const { ctx, groceries, sharedGroceries, dining, sharedDining, sharedTrips, unmatched, itemOn, shared } =
      await matched();
    const empty = await shared(unmatched);
    const merged = await deleteCategory(ctx, unmatched, { moveTo: groceries, merge: true });
    expect(await empty.sharedCategory()).toBe(sharedGroceries);
    await undoActivity({ db, user: ctx.user, now: NOW }, merged.activityId);
    expect(await empty.sharedCategory()).toBeNull();

    const [old, byHand, settled] = [await shared(dining), await shared(dining), await shared(dining)];
    await updateSharedItem(ctx, (await itemOn(byHand.lineId)).id, { sharedCategoryId: sharedTrips });
    await settled.putOnTab("closed");
    await deleteCategory(ctx, dining, { moveTo: groceries });
    expect(await old.sharedCategory()).toBe(sharedGroceries);
    expect(await byHand.sharedCategory()).toBe(sharedTrips);
    expect(await settled.sharedCategory()).toBe(sharedDining);
  });

  it("stays when the match moves to a category with none, and an empty one is filled in", async () => {
    const { ctx, dining, sharedDining, unmatched, itemOn, shared } = await matched();
    const [same, empty] = [await shared(dining), await shared(dining)];
    await updateSharedItem(ctx, (await itemOn(empty.lineId)).id, { sharedCategoryId: null });
    await deleteCategory(ctx, dining, { moveTo: unmatched, merge: true });
    expect(await same.sharedCategory()).toBe(sharedDining);
    expect(await empty.sharedCategory()).toBe(sharedDining);
  });
});
