/** The whole Settle up screen, over a tab played by the test. */
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import type { SettledTab, SettleItem, SettleView } from "../lib/settle";
import { press, showScreen, today, written } from "../test/screen";
import { ReceiptScreen } from "./ReceiptScreen";
import { SettlementsScreen } from "./SettlementsScreen";
import { SettleScreen } from "./SettleScreen";
import { UndoSettlement } from "./UndoSettlement";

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

const nothingOpen: SettleView = {
  pair: { id: "pair", usualSplitPlanId: "p1", usualSplitBps: 5000 },
  planA: plan("p1", "Robin"),
  planB: plan("p2", "Jamie"),
  sharedCategories: [{ id: "food", name: "Food", archived: false }],
  toShare: [],
  tabs: [],
  settled: [],
  moreSettled: false,
};
const settledTab = (tabName: string, netA: number): SettledTab => ({
  id: tabName,
  tabName,
  settledAt: Date.now(),
  netA,
});

test("the focus stays by a button that goes away, as each item is added to the tab", async () => {
  await page.viewport(1280, 900);
  const items = [item("Aritzia"), item("Best Buy")];
  const view = (): SettleView => ({
    ...nothingOpen,
    toShare: items.filter((i) => i.tabId === null),
    tabs: [{ id: "tab", name: "Everyday", isDefault: true, items: items.filter((i) => i.tabId === "tab") }],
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

test("a date in another year shows whole beside the narrower columns", async () => {
  await page.viewport(900, 800);
  const year = Number(today.slice(0, 4)) - 1;
  // May has the widest dates.
  const items = [{ ...item("Aritzia"), date: `${year}-05-30`, tabId: "tab" }];
  await showScreen(() => <SettleScreen planId="p1" tabId={undefined} onOpenTab={() => {}} />, {
    at: "/settle",
    answers: {
      "GET /api/plans/p1/settle": () => ({
        ...nothingOpen,
        tabs: [{ id: "tab", name: "Everyday", isDefault: true, items }],
      }),
    },
  });
  const date = page.getByText(`May 30, ${year}`, { exact: true });
  await expect.element(date).toBeVisible();
  await document.fonts.ready;
  const { scrollWidth, clientWidth } = date.element();
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
});

test("a shared part that can't be saved is said to be too large, not an amount, or not above zero", async () => {
  await page.viewport(1280, 900);
  const { asked } = await showScreen(() => <SettleScreen planId="p1" tabId={undefined} onOpenTab={() => {}} />, {
    at: "/settle",
    answers: { "GET /api/plans/p1/settle": () => ({ ...nothingOpen, toShare: [item("Aritzia")] }) },
  });
  await press(page.getByRole("button", { name: /^Change Aritzia/ }));
  const form = page.getByRole("dialog", { name: "Aritzia" });
  for (const [text, problem] of [
    ["99999999999999", '"99999999999999" is too large. Type one such as 10.00.'],
    ["abc", '"abc" isn\'t an amount. Type one such as 10.00.'],
    ["0", "Type a shared part above zero."],
    ["", "Type a shared part above zero."],
    ["11", "The shared part can't be more than the whole, $10.00."],
  ] as const) {
    await form.getByRole("textbox", { name: "Shared part" }).fill(text);
    await press(form.getByRole("button", { name: "Save", exact: true }));
    await expect.element(form.getByRole("alert")).toMatchTextContent(problem);
  }
  await form.getByRole("textbox", { name: "Shared part" }).fill("5");
  await expect.element(form.getByRole("alert")).not.toBeInTheDocument();
  expect(asked.filter((a) => !a.startsWith("GET"))).toEqual([]);
});

test.each([true, false])("Recently settled links to every settlement only when there are more: %s", async (more) => {
  const { asked } = await showScreen(() => <SettleScreen planId="p1" tabId={undefined} onOpenTab={() => {}} />, {
    at: "/settle",
    answers: {
      "GET /api/plans/p1/settle": () => ({ ...nothingOpen, settled: [settledTab("Trip", 10_00)], moreSettled: more }),
    },
  });
  const recent = page.getByRole("region", { name: "Recently settled" });
  await expect.element(recent.getByRole("link", { name: /Trip/ })).toHaveAttribute("href", "/plans/p1/settle/Trip");
  const all = recent.getByRole("link", { name: "See all" });
  if (more) await expect.element(all).toHaveAttribute("href", "/plans/p1/settle/all");
  else await expect.element(all).not.toBeInTheDocument();
  // The older ones wait until they're asked for.
  expect(asked).not.toContain("GET /api/plans/p1/settle/settlements");
});

test("the list of every settlement opens receipts that lead back to it, and Undo asks first", async () => {
  // The other plan's side: what plan A was owed, this one owed.
  const settlements = [settledTab("Cabin", 12_00), settledTab("Trip", -10_00)];
  const undone: string[] = [];
  await showScreen(
    () => (
      <>
        <SettlementsScreen planId="p1" />
        <UndoSettlement />
      </>
    ),
    {
      at: "/settle/all",
      answers: {
        "GET /api/plans/p1/settle": () => ({ ...nothingOpen, planA: plan("p2", "Jamie"), planB: plan("p1", "Robin") }),
        "GET /api/plans/p1/settle/settlements": () => ({
          settlements: settlements.filter((s) => !undone.includes(s.id)),
          page: 1,
          pages: 1,
        }),
        "POST /api/plans/p1/settle/settlements/:id/undo": ({ params }) => {
          undone.push(params["id"]!);
          return written("Undid the settlement.", ["settle"], "settlement.undo");
        },
      },
    },
  );
  const rows = page.getByRole("list", { name: "Settlements" }).getByRole("listitem");
  await expect.element(rows.nth(0)).toMatchTextContent("CabinYou owed Jamie $12.00");
  await expect.element(rows.nth(1)).toMatchTextContent("TripJamie owed you $10.00");
  await expect.element(rows.nth(1).getByRole("link")).toHaveAttribute("href", "/plans/p1/settle/Trip?from=all");

  await press(page.getByRole("button", { name: "Undo settling Trip" }));
  const asks = page.getByRole("dialog", { name: "Undo the settlement?" });
  await expect.element(asks.getByText("Trip: Jamie owed you $10.00")).toBeVisible();
  expect(undone).toEqual([]);
  await press(asks.getByRole("button", { name: "Undo", exact: true }));
  await expect.poll(() => rows.elements().length).toBe(1);
  expect(undone).toEqual(["Trip"]);
});

test("a page of settlements leads to the newer and older ones, and its receipts lead back to it", async () => {
  const asked: (string | null)[] = [];
  await showScreen(() => <SettlementsScreen planId="p1" page={2} />, {
    at: "/settle/all?page=2",
    answers: {
      "GET /api/plans/p1/settle": () => nothingOpen,
      "GET /api/plans/p1/settle/settlements": ({ query }) => {
        asked.push(query.get("page"));
        return { settlements: [settledTab("Trip", 10_00)], page: 2, pages: 3 };
      },
    },
  });
  const pages = page.getByRole("navigation", { name: "Pages" });
  await expect.element(pages.getByText("Page 2 of 3")).toBeVisible();
  expect(asked).toEqual(["2"]);
  await expect.element(pages.getByRole("link", { name: "Newer" })).toHaveAttribute("href", "/plans/p1/settle/all");
  await expect
    .element(pages.getByRole("link", { name: "Older" }))
    .toHaveAttribute("href", "/plans/p1/settle/all?page=3");
  await expect
    .element(page.getByRole("list", { name: "Settlements" }).getByRole("link"))
    .toHaveAttribute("href", "/plans/p1/settle/Trip?from=all&page=2");
});

test.each([
  ["all", undefined, "Settlements", "/plans/p1/settle/all"],
  ["all", 2, "Settlements", "/plans/p1/settle/all?page=2"],
  [undefined, undefined, "Settle up", "/plans/p1/settle"],
] as const)("a receipt opened from %s, page %s, goes back to %s", async (from, number, name, href) => {
  await showScreen(() => <ReceiptScreen planId="p1" settlementId="gone" from={from} page={number} />, {
    at: "/settle/gone",
    answers: {
      "GET /api/plans/p1/settle": () => nothingOpen,
      "GET /api/plans/p1/settle/settlements/gone": () =>
        Response.json({ error: { code: "already_undone", message: "It was undone." } }, { status: 409 }),
    },
  });
  await expect.element(page.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
});
