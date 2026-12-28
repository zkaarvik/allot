/** The whole Settle up screen, over a tab played by the test. */
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import type { SettleItem, SettleView } from "../lib/settle";
import { press, showScreen, today, written } from "../test/screen";
import { SettleScreen } from "./SettleScreen";

const item = (description: string): SettleItem => ({
  id: description,
  payerPlanId: "p1",
  date: today,
  description,
  originalAmount: -10_00,
  sharedAmount: -10_00,
  payerShareBps: 5000,
  sharedCategoryId: "food",
  tabId: null,
  lineId: `${description}-line`,
  transactionId: description,
  accountName: "Chequing",
  categoryName: "Groceries",
  updatedAt: 0,
});
const plan = (id: string, personName: string) => ({
  id,
  name: `${personName}'s plan`,
  personName,
  currency: "CAD",
  settlementAccountId: null,
});

test("the focus stays by a button that goes away, as each item is added to the tab", async () => {
  await page.viewport(1280, 900);
  const items = [item("Aritzia"), item("Best Buy")];
  const view = (): SettleView => ({
    pair: { id: "pair", usualSplitPlanId: "p1", usualSplitBps: 5000 },
    planA: plan("p1", "Robin"),
    planB: plan("p2", "Jamie"),
    sharedCategories: [{ id: "food", name: "Food", archived: false }],
    toShare: items.filter((i) => i.tabId === null),
    tabs: [{ id: "tab", name: "Everyday", isDefault: true, items: items.filter((i) => i.tabId === "tab") }],
    settled: [],
  });
  await showScreen(() => <SettleScreen planId="p1" tabId={undefined} onOpenTab={() => {}} />, {
    at: "/settle",
    answers: {
      "GET /api/plans/p1/settle": view,
      "POST /api/plans/p1/settle/move": ({ body }) => {
        const { itemIds, tabId } = body as { itemIds: string[]; tabId: string };
        for (const i of items) if (itemIds.includes(i.id)) i.tabId = tabId;
        return written("Added to the tab.", ["settle"], "shared.move");
      },
    },
  });
  const toShare = page.getByRole("region", { name: "Not on a tab" });
  const adds = toShare.getByRole("button", { name: /^Add (Aritzia|Best Buy) to/ });
  await press(adds.first());
  await expect.poll(() => adds.elements().length).toBe(1);
  await expect.poll(() => toShare.element().contains(document.activeElement)).toBe(true);
  await press(adds.first());
  await expect.element(toShare).not.toBeInTheDocument();
  await expect.poll(() => document.querySelectorAll("main :focus").length).toBe(1);
});
