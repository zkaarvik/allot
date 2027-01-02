/** The whole register, over a few transactions played by the test: where the focus goes, and what holds back a search. */
import { useState } from "react";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { APPROVALS_PAGE } from "../../domain/approvals";
import { addDays } from "../../domain/dates";
import { NEEDS_CATEGORY } from "../../domain/registerSearch";
import type { ApprovalItem, ApprovalsPage } from "../lib/approvals";
import type { RegisterPage, RegisterTransaction } from "../lib/register";
import type { RegisterFilters } from "../lib/registerFilters";
import type { ScheduledItem } from "../lib/scheduled";
import type { meQuery } from "../lib/queries";
import type { Sharing } from "../lib/sharing";
import { smallPlan } from "../test/plan";
import { account, type Answers, button, choose, press, showScreen, today, written } from "../test/screen";
import { Toaster } from "../ui/Toaster";
import { Register } from "./Register";

type Me = Awaited<ReturnType<NonNullable<typeof meQuery.queryFn>>>;

beforeEach(() => page.viewport(1280, 900));

const transaction = (payee: string, categoryId: string | null = "groceries"): RegisterTransaction => ({
  id: payee,
  accountId: "a1",
  date: today,
  amount: -10_00,
  payee,
  memo: null,
  status: "posted",
  cleared: "uncleared",
  needsReview: false,
  source: "manual",
  transferAccountId: null,
  transferTransactionId: null,
  transferLines: [],
  lines: [{ id: `${payee}-line`, transactionId: payee, categoryId, amount: -10_00, memo: null, shared: null }],
});

const toApprove = (payee: string, suggestedCategoryId: string | null) =>
  ({
    ...transaction(payee, null),
    needsReview: true,
    needsCategory: true,
    suggestedCategoryId,
    suggestedShared: false,
    suggestedSame: null,
    suggestedTransfer: null,
  }) as ApprovalItem;

const scheduled = (payee: string, days: number): ScheduledItem => ({
  id: payee,
  accountId: "a1",
  transferAccountId: null,
  frequency: "monthly",
  nextDate: addDays(today, days),
  amount: -50_00,
  payee,
  memo: null,
  lines: [{ id: `${payee}-line`, categoryId: "groceries", amount: -50_00, memo: null }],
});

interface Opened {
  waiting?: ApprovalItem[];
  upcoming?: ScheduledItem[];
  answers?: Answers;
  /** What the register is filtered by when it opens. */
  filters?: RegisterFilters;
}

async function open({ waiting = [], upcoming = [], answers: more, filters: first = {} }: Opened = {}) {
  let register = ["Aritzia", "Best Buy", "Costco"].map((payee) => transaction(payee));
  const order = waiting.map((t) => t.id);
  /** What each change to a transaction sent. */
  const sent: unknown[] = [];
  const plan = smallPlan([
    { id: "groceries", name: "Groceries" },
    { id: "dining", name: "Dining out" },
  ]);
  const answers: Answers = {
    ...plan.answers,
    "GET /api/me": () =>
      ({
        user: { id: "u1", name: "Robin", email: "robin@example.com" },
        household: { name: "", bankCountry: "CA", timeZone: "America/Vancouver", importDailyLimit: true },
        plans: [],
        defaultPlanId: null,
      }) satisfies Me,
    "GET /api/plans/p1/transactions": ({ query }) => {
      const q = query.get("search");
      const transactions = q ? register.filter((t) => t.payee!.toLowerCase().includes(q)) : register;
      return { transactions, nextCursor: null, total: q ? transactions.length : null } satisfies RegisterPage;
    },
    "PUT /api/plans/p1/transactions/:id": ({ params, body }) => {
      sent.push(body);
      const { payee } = body as { payee: string };
      register = register.map((t) => (t.id === params["id"] ? { ...t, payee } : t));
      return written("Changed.", ["register"], "transaction.update");
    },
    "GET /api/plans/p1/approvals": ({ query }) => {
      const after = query.get("cursor")?.split("|")[1];
      const rest = after ? waiting.filter((t) => order.indexOf(t.id) > order.indexOf(after)) : waiting;
      const transactions = rest.slice(0, APPROVALS_PAGE);
      const last = rest.length > transactions.length ? transactions.at(-1)! : null;
      return {
        transactions,
        total: after ? null : waiting.length,
        nextCursor: last && `${last.date}|${last.id}`,
        vanished: [],
      } satisfies ApprovalsPage;
    },
    "POST /api/plans/p1/approvals": ({ body }) => {
      const approved = (body as { items: { transactionId: string }[] }).items.map((i) => i.transactionId);
      waiting = waiting.filter((t) => !approved.includes(t.id));
      return { ...written("Approved.", ["approvals", "register"], "transaction.approve"), value: { approved } };
    },
    "GET /api/plans/p1/scheduled": () => ({ due: 0, scheduled: upcoming }),
    "DELETE /api/plans/p1/scheduled/:id": ({ params }) => {
      upcoming = upcoming.filter((t) => t.id !== params["id"]);
      return written("Deleted.", ["scheduled"], "scheduled.delete");
    },
    ...more,
  };
  function Screen() {
    const [filters, setFilters] = useState(first);
    return (
      <main>
        <Register
          planId="p1"
          accountId="a1"
          filters={filters}
          setFilters={(change) => setFilters((now) => ({ ...now, ...change }))}
        />
        <Toaster />
      </main>
    );
  }
  const shown = await showScreen(Screen, { at: "/accounts/a1", answers });
  if (Object.keys(first).length === 0) await expect.element(button(/^Change Costco/)).toBeVisible();
  return { ...shown, sent };
}

const region = (name: string) => page.getByRole("region", { name, exact: true });

/** Whether each row's date is on one line, with what's beside it starting at the same place in every row. */
function datesLinedUp(name: string) {
  const rows = [...region(name).element().querySelectorAll("li")].map((li) => [...li.children] as HTMLElement[]);
  const lines = rows.map(([date]) => date!.offsetHeight / parseFloat(getComputedStyle(date!).lineHeight));
  return lines.every((n) => n < 1.5) && new Set(rows.map(([, beside]) => beside!.offsetLeft)).size === 1;
}

/** How far the outline around what has the focus goes above or below a box. */
function outlinePast(box: Element) {
  const style = getComputedStyle(document.activeElement!);
  const out = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
  const inner = document.activeElement!.getBoundingClientRect();
  const outer = box.getBoundingClientRect();
  return Math.max(outer.top - (inner.top - out), inner.bottom + out - outer.bottom);
}

test("the outline around what has the focus stays inside its row, where the next one can't cover it", async () => {
  await open({
    waiting: [toApprove("Starbucks", null), toApprove("Safeway", "groceries")],
    upcoming: [scheduled("Rent", 3)],
  });
  const upcoming = region("Upcoming").getByRole("button", { name: /upcoming/ });
  await expect.element(upcoming).toBeVisible();
  await userEvent.keyboard("{Tab}");
  const inside = async (control: Element, box: Element) => {
    (control as HTMLElement).focus();
    await expect.poll(() => getComputedStyle(control).outlineStyle).toBe("solid");
    expect(outlinePast(box), control.getAttribute("aria-label") ?? control.textContent).toBeLessThanOrEqual(0);
  };
  await inside(upcoming.element(), region("Upcoming").element());
  const rows = [...document.querySelectorAll("[data-approve], [data-register]")];
  expect(rows).toHaveLength(5);
  for (const row of rows) for (const control of row.querySelectorAll("button")) await inside(control, row);
});

test("removing a split's line goes on to the next one's button, or to a field when the last can't go", async () => {
  await open();
  await press(button("Add a transaction"));
  const row = page.getByRole("form", { name: "Add a transaction" });
  await press(row.getByRole("button", { name: "Split", exact: true }));
  await press(row.getByRole("button", { name: "Add a line" }));
  // Its category's list opens by itself, and closes as the focus leaves it.
  await expect.element(page.getByRole("listbox")).toBeVisible();
  await userEvent.keyboard("{Tab}");
  const lines = row.getByRole("button", { name: /^Remove line/ });
  await expect.poll(() => lines.elements().length).toBe(3);
  await press(lines.first());
  await expect.poll(() => lines.elements().length).toBe(2);
  await expect.element(lines.first()).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(row.getByRole("textbox", { name: "Amount for line 1" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(row).not.toBeInTheDocument();
  await expect.element(button("Add a transaction")).toHaveFocus();
});

test("Deselect goes back to the ticked row", async () => {
  await open();
  (page.getByRole("checkbox", { name: /^Select Best Buy/ }).element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await press(button("Deselect"));
  await expect.element(button(/^Change Best Buy/)).toHaveFocus();
});

test("Escape unticks every row, once nothing else is open", async () => {
  await open();
  const bar = region("Selected transactions");
  const tick = (payee: string) => page.getByRole("checkbox", { name: new RegExp(`^Select ${payee}`) });
  await userEvent.click(tick("Best Buy"));
  await userEvent.click(tick("Costco"));

  // A menu closes first.
  await press(button("Mark as"));
  await expect.element(page.getByRole("menu")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  await expect.element(bar).toBeVisible();

  // So does a row being changed.
  await press(button(/^Change Aritzia/));
  const row = page.getByRole("form", { name: "Change Aritzia" });
  await expect.element(row).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(row).not.toBeInTheDocument();
  await expect.element(bar).toBeVisible();

  // The focus stays in the list when the bar that had it goes.
  (button("Deselect").element() as HTMLElement).focus();
  await userEvent.keyboard("{Escape}");
  await expect.element(bar).not.toBeInTheDocument();
  await expect.element(tick("Best Buy")).not.toBeChecked();
  await expect.element(tick("Costco")).not.toBeChecked();
  expect(document.activeElement?.closest("[data-register]")).not.toBeNull();
});

test("approving goes on to what's still to approve", async () => {
  await open({ waiting: [toApprove("Starbucks", null), toApprove("Safeway", "groceries")] });
  const waiting = region("To approve");
  await press(waiting.getByRole("button", { name: /^Categorize Starbucks/ }));
  await userEvent.fill(waiting.getByRole("combobox", { name: "Category" }), "dining");
  await userEvent.click(page.getByRole("option", { name: /Dining out/ }));
  await userEvent.keyboard("{Enter}");
  await expect.element(waiting.getByRole("button", { name: /^Change Starbucks/ })).not.toBeInTheDocument();
  await expect.element(waiting.getByRole("button", { name: /^Change Safeway/ })).toHaveFocus();
});

test("one to approve with no category stays open at its category, with nothing saved", async () => {
  const { asked, sent } = await open({ waiting: [toApprove("Starbucks", null)] });
  const waiting = region("To approve");
  await userEvent.click(waiting.getByRole("button", { name: /^Change Starbucks/ }));
  const category = waiting.getByRole("combobox", { name: "Category" });
  await userEvent.fill(waiting.getByRole("textbox", { name: "Amount" }), "-12.50");
  asked.length = 0;
  await userEvent.click(waiting.getByRole("button", { name: "Save and approve" }));
  await expect.element(waiting.getByText("Choose a category first.")).toBeVisible();
  await expect.element(category).toHaveFocus();
  expect(asked.filter((request) => !request.startsWith("GET"))).toEqual([]);

  await userEvent.click(page.getByRole("option", { name: /Dining out/ }));
  await userEvent.click(waiting.getByRole("button", { name: "Save and approve" }));
  await expect.element(waiting).not.toBeInTheDocument();
  expect(sent).toMatchObject([{ lines: [{ categoryId: "dining", amount: -12_50 }] }]);
});

for (const where of ["row", "dialog"] as const) {
  test(`in a new transaction's ${where}, being asked for the amount ends once it's typed`, async () => {
    await open();
    await press(button("Add a transaction"));
    if (where === "dialog") await press(button("More details"));
    const form = page.getByRole(where === "row" ? "form" : "dialog", { name: "Add a transaction" });
    await press(form.getByRole("button", { name: "Add", exact: true }));
    await expect.element(form.getByRole("alert")).toHaveTextContent("Type the amount, such as 12.50.");
    // Changing another field doesn't fix it.
    await form.getByRole("combobox", { name: "Payee" }).fill("Safeway");
    await expect.element(form.getByRole("alert")).toBeVisible();
    const amount = form.getByRole("textbox", { name: "Amount" });
    await amount.fill("8.25");
    await expect.element(form.getByRole("alert")).not.toBeInTheDocument();
    // Emptying it isn't a try at saving.
    await amount.fill("");
    await expect.element(form.getByRole("alert")).not.toBeInTheDocument();
  });
}

test("a split to approve stays open at its first line with no category", async () => {
  const split = toApprove("Safeway", null);
  const [line] = split.lines;
  split.lines = [
    { ...line!, id: "one", amount: -6_00, categoryId: "groceries" },
    { ...line!, id: "two", amount: -4_00, categoryId: null },
  ];
  const { asked } = await open({ waiting: [split] });
  const waiting = region("To approve");
  await userEvent.click(waiting.getByRole("button", { name: /^Change Safeway/ }).first());
  asked.length = 0;
  await userEvent.click(waiting.getByRole("button", { name: "Approve", exact: true }));
  await expect.element(waiting.getByText("Choose a category for each line first.")).toBeVisible();
  await expect.element(waiting.getByRole("combobox", { name: "Category for line 2" })).toHaveFocus();
  expect(asked.filter((request) => !request.startsWith("GET"))).toEqual([]);
});

test("More details of one to approve saves what was typed in its row, then approves it", async () => {
  const { asked, sent } = await open({ waiting: [toApprove("Safeway", "groceries")] });
  const waiting = region("To approve");
  await userEvent.click(waiting.getByRole("button", { name: /^Change Safeway/ }));
  await userEvent.fill(waiting.getByRole("textbox", { name: "Amount" }), "-12.50");
  await userEvent.click(waiting.getByRole("button", { name: "More details" }));
  const dialog = page.getByRole("dialog");
  asked.length = 0;
  await userEvent.click(dialog.getByRole("button", { name: "Save and approve" }));
  await expect.element(waiting).not.toBeInTheDocument();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(asked.filter((request) => !request.startsWith("GET"))).toEqual([
    "PUT /api/plans/p1/transactions/Safeway",
    "POST /api/plans/p1/approvals",
  ]);
  expect(sent[0]).toMatchObject({ lines: [{ categoryId: "groceries", amount: -12_50 }] });
});

test("a shared one can still be unticked with a tracking account chosen, before it moves there", async () => {
  const shop = toApprove("Safeway", "groceries");
  const shared = {
    id: "item",
    state: "to_share" as const,
    tabId: null,
    sharedAmount: 10_00,
    payerShareBps: 5000,
    sharedCategoryId: null,
  };
  shop.lines = shop.lines.map((l) => ({ ...l, shared }));
  const { asked } = await open({
    waiting: [shop],
    answers: {
      "GET /api/plans/p1/accounts": () => ({
        accounts: [account("a1", "Chequing"), { ...account("a2", "House"), kind: "investment", onBudget: false }],
      }),
      "GET /api/sharing": () =>
        ({
          pairs: [
            {
              id: "pair",
              householdId: "h1",
              planAId: "p1",
              planBId: "p2",
              usualSplitPlanId: null,
              usualSplitBps: 5000,
              defaultTabId: "tab",
              createdAt: 0,
              updatedAt: 0,
            },
          ],
          sharedCategories: [],
          mappings: [],
          settlementAccounts: {},
        }) satisfies Sharing,
      "POST /api/plans/p1/shared/remove": () => written("Marked as not shared.", ["register"], "shared.untick"),
    },
  });
  const waiting = region("To approve");
  await userEvent.click(waiting.getByRole("button", { name: /^Change Safeway/ }));
  await userEvent.click(waiting.getByRole("button", { name: "More details" }));
  const dialog = page.getByRole("dialog");
  await userEvent.click(dialog.getByRole("button", { name: /Account/ }));
  await userEvent.click(page.getByRole("option", { name: /House/ }));
  asked.length = 0;
  await userEvent.click(dialog.getByText(/^Shared with/));
  await userEvent.click(dialog.getByRole("button", { name: "Save", exact: true }));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(asked.filter((request) => !request.startsWith("GET"))).toEqual([
    "POST /api/plans/p1/shared/remove",
    "PUT /api/plans/p1/transactions/Safeway",
  ]);
});

test("More details of a split to approve asks for each line's category before saving", async () => {
  const split = toApprove("Safeway", null);
  const [line] = split.lines;
  split.lines = [
    { ...line!, id: "one", amount: -6_00, categoryId: "groceries" },
    { ...line!, id: "two", amount: -4_00, categoryId: null },
  ];
  const { asked } = await open({ waiting: [split] });
  const waiting = region("To approve");
  await userEvent.click(waiting.getByRole("button", { name: /^Change Safeway/ }).first());
  await userEvent.click(waiting.getByRole("button", { name: "More details" }));
  const dialog = page.getByRole("dialog");
  asked.length = 0;
  await userEvent.click(dialog.getByRole("button", { name: "Save and approve" }));
  await expect.element(dialog.getByText("Choose a category for each line first.")).toBeVisible();
  expect(asked.filter((request) => !request.startsWith("GET"))).toEqual([]);
});

test("deleting scheduled transactions goes on to the next one, then to the first row below", async () => {
  await open({ upcoming: [scheduled("Hollyburn", 5), scheduled("Telus", 6)] });
  await press(page.getByRole("button", { name: /2 upcoming/ }));
  await choose(page.getByRole("button", { name: /^Options for Hollyburn/ }), "Delete");
  const telus = page.getByRole("button", { name: /^Options for Telus/ });
  await expect.element(telus).toHaveFocus();
  await choose(telus, "Delete");
  await expect.element(region("Upcoming")).not.toBeInTheDocument();
  await expect.element(button(/^Change Aritzia/)).toHaveFocus();
});

test("dates in another year stay on one line in Upcoming and the bank's removed ones", async () => {
  const removed = (payee: string, date: string) => ({
    id: payee,
    accountId: "a1",
    date,
    payee,
    amount: -5_00,
    vanishedAt: 0,
  });
  const vanished = [removed("Bakery", today), removed("Bookshop", `${Number(today.slice(0, 4)) - 1}-12-28`)];
  const nextYear: ScheduledItem = {
    ...scheduled("Car insurance", 0),
    nextDate: `${Number(today.slice(0, 4)) + 1}-03-28`,
    amount: -1450_00,
  };
  await open({
    upcoming: [scheduled("Telus", 0), nextYear],
    answers: {
      "GET /api/plans/p1/approvals": () =>
        ({ transactions: [], total: 0, nextCursor: null, vanished }) satisfies ApprovalsPage,
    },
  });
  await press(page.getByRole("button", { name: /2 upcoming/ }));
  await expect.element(region("Upcoming").getByText("Car insurance")).toBeVisible();
  expect(datesLinedUp("Upcoming")).toBe(true);
  expect(datesLinedUp("Removed by the bank")).toBe(true);
});

test("searching is held back while a row has changes that aren't saved", async () => {
  const { asked } = await open();
  await userEvent.click(button(/^Change Costco/));
  await userEvent.fill(page.getByRole("combobox", { name: "Payee" }), "Costco Wholesale");
  const search = page.getByRole("searchbox");
  asked.length = 0;
  await userEvent.fill(search, "telus");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Save or cancel the changes to Costco first.")).toBeVisible();
  await expect.element(search).toHaveValue("");
  expect(asked).toEqual([]);

  await userEvent.click(button("Save"));
  await expect.element(button(/^Change Costco Wholesale/)).toBeVisible();
  await userEvent.fill(search, "telus");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("No transactions match.")).toBeVisible();
  await userEvent.click(button("Empty the search"));
  await expect.element(button(/^Change Costco Wholesale/)).toBeVisible();
});

test("one added while searching is said on the screen when it doesn't match, and not when it does", async () => {
  let added = transaction("");
  const { asked } = await open({
    answers: {
      "GET /api/plans/p1/transactions": ({ query }) => {
        const all = [added, transaction("Costco")].filter((t) => t.payee);
        const transactions = all.filter((t) => t.payee!.toLowerCase().includes(query.get("search") ?? ""));
        return { transactions, nextCursor: null, total: transactions.length } satisfies RegisterPage;
      },
      "POST /api/plans/p1/transactions": ({ body }) => {
        added = transaction((body as { payee: string }).payee);
        return { ...written(`Added ${added.payee}.`, ["register"], "transaction.create"), value: added };
      },
    },
  });
  await userEvent.fill(page.getByRole("searchbox"), "costco");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("1 transaction matches.")).toBeVisible();
  await press(button("Add a transaction"));
  const row = page.getByRole("form", { name: "Add a transaction" });
  const add = async (payee: string) => {
    asked.length = 0;
    await userEvent.fill(row.getByRole("combobox", { name: "Payee" }), payee);
    await userEvent.fill(row.getByRole("textbox", { name: "Amount" }), "-10");
    await userEvent.keyboard("{Enter}");
    // Once it's saved, a fresh row is there for the next one.
    await expect.element(row.getByRole("combobox", { name: "Payee" })).toHaveValue("");
    expect(asked).toContain("POST /api/plans/p1/transactions");
  };

  await add("Costco Gas");
  await expect.element(page.getByText("Added Costco Gas.")).toBeInTheDocument();
  await expect.element(button("Undo")).not.toBeInTheDocument();
  await add("Telus");
  await expect.element(page.getByText("Added Telus.")).toBeVisible();
  await expect.element(button("Undo")).toBeVisible();
});

test("one changed while searching is said on the screen when it stops matching, and not when it still does", async () => {
  await open();
  await userEvent.fill(page.getByRole("searchbox"), "costco");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("1 transaction matches.")).toBeVisible();
  const rename = async (payee: string) => {
    await userEvent.click(button(/^Change Costco/));
    await userEvent.fill(page.getByRole("combobox", { name: "Payee" }), payee);
    await userEvent.click(button("Save"));
  };

  await rename("Costco Gas");
  await expect.element(button(/^Change Costco Gas/)).toBeVisible();
  await expect.element(page.getByText("Changed.")).toBeInTheDocument();
  await expect.element(button("Undo")).not.toBeInTheDocument();
  await rename("Zed shop");
  await expect.element(page.getByText("No transactions match.")).toBeVisible();
  await expect.element(page.getByText("Changed.")).toBeVisible();
  await expect.element(button("Undo")).toBeVisible();
});

test("one marked cleared is said on the screen when that takes it out of the list, from its row or its menu", async () => {
  let register = ["Aritzia", "Best Buy", "Costco"].map((payee) => transaction(payee));
  await open({
    filters: { status: "uncleared" },
    answers: {
      "GET /api/plans/p1/transactions": ({ query }) => {
        const status = query.get("status");
        const transactions = register.filter((t) => !status || t.cleared === status);
        return { transactions, nextCursor: null, total: transactions.length } satisfies RegisterPage;
      },
      "PUT /api/plans/p1/transactions/:id/cleared": ({ params }) => {
        register = register.map((t) => (t.id === params["id"] ? { ...t, cleared: "cleared" } : t));
        return written(`Marked ${params["id"]} cleared.`, ["register"], "transaction.cleared");
      },
    },
  });
  const row = (payee: string) => button(new RegExp(`^Change ${payee}`));
  await expect.element(row("Costco")).toBeVisible();

  (row("Aritzia").element() as HTMLElement).focus();
  await userEvent.keyboard("l");
  await expect.element(row("Aritzia")).not.toBeInTheDocument();
  await expect.element(page.getByText("Marked Aritzia cleared.")).toBeVisible();
  await expect.element(button("Undo")).toBeVisible();

  await userEvent.click(row("Costco"), { button: "right" });
  await press(page.getByRole("menuitem", { name: "Mark as cleared", exact: true }));
  await expect.element(row("Costco")).not.toBeInTheDocument();
  await expect.element(page.getByText("Marked Costco cleared.")).toBeVisible();
});

test("filtered to what needs a category, those to approve that need one are there too, and counted", async () => {
  const waiting = [toApprove("Earls", null), toApprove("Fido", null)];
  const mystery = transaction("Mystery", null);
  await open({
    filters: { categories: [NEEDS_CATEGORY] },
    answers: {
      "GET /api/plans/p1/transactions": ({ query }) => {
        const filtered = query.get("categories") === NEEDS_CATEGORY;
        const transactions = filtered ? [mystery] : [mystery, transaction("Costco")];
        return { transactions, nextCursor: null, total: filtered ? 1 : null } satisfies RegisterPage;
      },
      "GET /api/plans/p1/approvals": ({ query }) => {
        const ready = { ...toApprove("Telus", null), needsCategory: false };
        const transactions = query.has("needsCategory") ? waiting : [...waiting, ready];
        return { transactions, total: transactions.length, nextCursor: null, vanished: [] } satisfies ApprovalsPage;
      },
    },
  });
  const above = region("To approve");
  await expect.element(above.getByRole("heading", { name: "2 transactions to approve" })).toBeVisible();
  await expect.element(above.getByRole("button", { name: /^Categorize Earls/ })).toBeVisible();
  await expect.element(button(/^Change Mystery/)).toBeVisible();
  await expect.element(page.getByText("3 transactions match. 1 transaction to approve isn't included.")).toBeVisible();
  await press(button("Clear"));
  await expect.element(above.getByRole("heading", { name: "3 transactions to approve" })).toBeVisible();
  await expect.element(button(/^Change Costco/)).toBeVisible();
});

test("the payees load once the focus reaches Add a transaction, not before", async () => {
  const payees = "GET /api/plans/p1/payees";
  const adding = await open();
  expect(adding.asked).not.toContain(payees);
  (button("Add a transaction").element() as HTMLElement).focus();
  await expect.poll(() => adding.asked).toContain(payees);
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("combobox", { name: "Payee" })).toHaveFocus();
  expect(adding.asked.filter((request) => request === payees)).toHaveLength(1);
});

const shops = (count: number, suggested: string | null, name = "Shop") =>
  Array.from({ length: count }, (_, i) => toApprove(`${name} ${i}`, suggested));
const approvals = (asked: string[], method: string) =>
  asked.filter((a) => a === `${method} /api/plans/p1/approvals`).length;

test("what waits loads as it's scrolled to, and one press approves what's loaded, with one Undo", async () => {
  const undone: string[] = [];
  let undoing = 0;
  const { asked } = await open({
    waiting: shops(450, "groceries"),
    answers: {
      "POST /api/plans/p1/activity/:id/undo": async ({ params }) => {
        expect(++undoing).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, 20));
        undoing--;
        undone.push(params["id"]!);
        return written("Undid.", ["approvals", "register"], "undo");
      },
    },
  });
  const waiting = region("To approve");
  await expect.element(waiting.getByRole("heading", { name: "450 transactions to approve" })).toBeVisible();
  await expect.element(waiting.getByRole("button", { name: "Approve 200 transactions" })).toBeVisible();
  expect(approvals(asked, "GET")).toBe(1);

  waiting
    .getByRole("button", { name: /^Change Shop 199,/ })
    .element()
    .scrollIntoView();
  await expect.element(waiting.getByRole("button", { name: "Approve 400 transactions" })).toBeInTheDocument();
  expect(approvals(asked, "GET")).toBe(2);

  // The 50 that weren't loaded are still there, and come next.
  await press(waiting.getByRole("button", { name: "Approve 400 transactions" }));
  await expect.element(waiting.getByRole("heading", { name: "50 transactions to approve" })).toBeVisible();
  await expect.element(waiting.getByRole("button", { name: "Approve 50 transactions" })).toBeVisible();
  expect(approvals(asked, "POST")).toBe(4);
  expect(approvals(asked, "GET")).toBe(3);
  await expect.element(page.getByText("Approved 400 transactions")).toBeVisible();
  await press(button("Undo"));
  await expect.poll(() => undone).toHaveLength(4);
  const number = (id: string) => Number(id.split("-")[1]);
  expect(undone.map(number)).toEqual(undone.map(number).sort((a, b) => b - a));
});

test("ones that are ready can be reached behind a page of ones that need a category", async () => {
  await open({ waiting: [...shops(200, null, "Unknown"), ...shops(2, "groceries")] });
  const waiting = region("To approve");
  const last = waiting.getByRole("button", { name: /^Change Unknown 199,/ });
  await expect.element(last).toBeInTheDocument();
  expect(waiting.getByRole("button", { name: /^Approve/ }).elements()).toEqual([]);
  last.element().scrollIntoView();
  await press(waiting.getByRole("button", { name: "Approve 2 transactions" }));
  await expect.element(waiting.getByRole("heading", { name: "200 transactions to approve" })).toBeVisible();
});

test("approving one keeps the place in several loaded pages, without reading them again", async () => {
  const { asked } = await open({ waiting: shops(450, "groceries") });
  const waiting = region("To approve");
  const row = (i: number) => waiting.getByRole("button", { name: new RegExp(`^Change Shop ${i},`) });
  await expect.element(row(199)).toBeInTheDocument();
  row(199).element().scrollIntoView();
  await expect.element(row(399)).toBeInTheDocument();
  (row(250).element() as HTMLElement).focus();
  const { top } = row(250).element().getBoundingClientRect();
  await userEvent.keyboard("a");
  await expect.element(row(250)).not.toBeInTheDocument();
  await expect.element(waiting.getByRole("heading", { name: "449 transactions to approve" })).toBeInTheDocument();
  await expect.element(row(251)).toHaveFocus();
  expect(Math.abs(row(251).element().getBoundingClientRect().top - top)).toBeLessThan(40);
  await expect.element(row(399)).toBeInTheDocument();
  expect(approvals(asked, "GET")).toBe(2);
});

test("a page that can't be loaded says so, and can be tried again", async () => {
  let failing = true;
  const all = shops(250, "groceries");
  await open({
    answers: {
      "GET /api/plans/p1/approvals": ({ query }) => {
        if (!query.has("cursor"))
          return {
            transactions: all.slice(0, 200),
            total: 250,
            nextCursor: "x|y",
            vanished: [],
          } satisfies ApprovalsPage;
        if (failing) return Response.json({ error: { code: "internal", message: "No." } }, { status: 500 });
        return { transactions: all.slice(200), total: null, nextCursor: null, vanished: [] } satisfies ApprovalsPage;
      },
    },
  });
  const waiting = region("To approve");
  const last = waiting.getByRole("button", { name: /^Change Shop 199,/ });
  await expect.element(last).toBeInTheDocument();
  last.element().scrollIntoView();
  await expect.element(waiting.getByText("Earlier transactions couldn't be loaded.")).toBeInTheDocument();
  failing = false;
  await press(waiting.getByRole("button", { name: "Try again" }));
  await expect.element(waiting.getByRole("button", { name: "Approve 250 transactions" })).toBeInTheDocument();
});

test("in a narrow window, an account's name and a new row's fields have room beside a long balance", async () => {
  await page.viewport(640, 900);
  // As wide as the screen is beside the strip of icons.
  document.body.style.paddingLeft = "68px";
  onTestFinished(() => void document.body.style.removeProperty("padding-left"));
  const chequing = { ...account("a1", "Chequing"), balance: -4_999_999_998_007_00, clearedBalance: 2_000_00 };
  await open({ answers: { "GET /api/plans/p1/accounts": () => ({ accounts: [chequing] }) } });
  const name = page.getByRole("heading", { name: "Chequing", exact: true }).element();
  expect(name.clientWidth).toBeGreaterThan(0);
  expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
  // The parts of the balance stay together, apart from what's said about the bank.
  const cleared = page.getByText("$2,000.00 cleared", { exact: true }).element().getBoundingClientRect();
  const uncleared = page
    .getByText(/^−\$[\d,.]+ not cleared$/)
    .element()
    .getBoundingClientRect();
  expect(uncleared.top).toBe(cleared.top);
  await expect.element(button("Link a bank")).toBeVisible();
  expect(button("Link a bank").element().getBoundingClientRect().top).toBeGreaterThanOrEqual(cleared.bottom);

  await userEvent.click(button("Add a transaction"));
  const row = page.getByRole("form", { name: "Add a transaction" });
  for (const field of ["Payee", "Category"]) {
    const { width } = row.getByRole("combobox", { name: field }).element().getBoundingClientRect();
    expect(width, field).toBeGreaterThan(200);
  }
});

test("with no accounts, All accounts offers to add one, then opens it", async () => {
  let accounts: ReturnType<typeof account>[] = [];
  const { address } = await showScreen(
    () => (
      <main>
        <Register planId="p1" filters={{}} setFilters={() => {}} />
      </main>
    ),
    {
      at: "/accounts",
      answers: {
        ...smallPlan([]).answers,
        "GET /api/plans/p1/accounts": () => ({ accounts }),
        "GET /api/plans/p1/transactions": () =>
          ({ transactions: [], nextCursor: null, total: null }) satisfies RegisterPage,
        "POST /api/plans/p1/accounts": () => {
          accounts = [account("a1", "Chequing")];
          return { ...written("Added Chequing.", ["accounts"], "account.create"), value: { id: "a1" } };
        },
      },
    },
  );
  await press(button("Add an account"));
  const dialog = page.getByRole("dialog", { name: "Add an account" });
  await userEvent.fill(dialog.getByRole("textbox", { name: "Account name" }), "Chequing");
  await press(dialog.getByRole("button", { name: "Add", exact: true }));
  await expect.poll(address).toBe("/plans/p1/accounts/a1");
  await expect.element(dialog).not.toBeInTheDocument();
});
