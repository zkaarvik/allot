/** The whole plan screen, over a small plan played by the test: where the focus goes, the arrow keys, and the months beside. */
import { onlineManager } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { addMonths, type Month, monthLabel } from "../../domain/months";
import { cents } from "../../domain/money";
import { NEEDS_CATEGORY } from "../../domain/registerSearch";
import { setConnection } from "../lib/connection";
import type { MonthView } from "../lib/plan";
import { smallPlan } from "../test/plan";
import { type Answers, type Asked, button, choose, press, showScreen, thisMonth } from "../test/screen";
import { PlanScreen } from "./PlanScreen";

beforeEach(() => page.viewport(1280, 900));

function Screen() {
  const month = useLocation({ select: (l) => l.pathname }).split("/")[3]!;
  return <PlanScreen planId="p1" month={month} />;
}

const groceries = { id: "groceries", name: "Groceries" };
const dining = { id: "dining", name: "Dining out" };

async function open(categories: Parameters<typeof smallPlan>[0] = [groceries, dining]) {
  const plan = smallPlan(categories);
  const shown = await showScreen(Screen, { at: `/${thisMonth}`, answers: plan.answers });
  await expect.element(field("Groceries")).toHaveValue("$0.00");
  return { ...plan, ...shown };
}

const field = (name: string) => page.getByRole("textbox", { name: `Assigned to ${name}`, exact: true });
const region = (name: string) => page.getByRole("region", { name, exact: true });
const coin = () => region("Waiting for a job");

/** Has a change still be saving half a second after its dialog opened, when React Aria gives a dialog the focus if nothing has it. */
function slowly(answers: Answers, request: string) {
  const answer = answers[request]!;
  answers[request] = async (asked) => {
    await new Promise((done) => setTimeout(done, 600));
    return answer(asked);
  };
}

test("the focus stays by a button that goes away once the money is assigned", async () => {
  await open([{ ...groceries, monthlyTarget: 300_00 }, dining]);
  // Every target reached: on to what else can be done about the money.
  await press(coin().getByRole("button", { name: /to reach 1 target/ }));
  await expect.element(coin().getByRole("button", { name: /to reach/ })).not.toBeInTheDocument();
  await expect.element(coin().getByRole("button", { name: "Assign $700.00" })).toHaveFocus();

  // More than there is: Take back stands in for Assign.
  await userEvent.keyboard("{Enter}");
  await userEvent.fill(page.getByRole("dialog").getByRole("textbox", { name: "Amount" }), "800");
  await press(page.getByRole("option", { name: /Dining out/ }));
  await expect.element(coin().getByRole("button", { name: "Take back $100.00" })).toHaveFocus();

  // An amount that's chosen turns off.
  await press(button("Groceries"));
  const amounts = page.getByRole("region", { name: "Set Assigned to" });
  await expect.element(amounts).toBeVisible();
  const chosen = [...amounts.element().querySelectorAll<HTMLElement>("button:enabled")][0]!;
  chosen.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(coin().getByRole("button", { name: "Take back $100.00" })).not.toBeInTheDocument();
  await expect.poll(() => amounts.element().querySelectorAll("button:focus:enabled")).toHaveLength(1);
});

test("the focus goes back to what opened a form, or what was renamed", async () => {
  await open();
  await press(button("Add a category to Everyday"));
  await expect.element(page.getByRole("textbox", { name: "Category name" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Add a category to Everyday")).toHaveFocus();
  await press(button("Add a group"));
  await expect.element(page.getByRole("textbox", { name: "Group name" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Add a group")).toHaveFocus();

  await choose(button("Everyday"), "Rename");
  await expect.element(page.getByRole("textbox", { name: "Group name" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Everyday")).toHaveFocus();
  await choose(button("Everyday"), "Rename");
  await expect.element(page.getByRole("textbox", { name: "Group name" })).toHaveFocus();
  // Saving without a name asks for one, until there is one.
  await userEvent.keyboard("{Backspace}{Enter}");
  await expect.element(page.getByRole("alert")).toBeVisible();
  await userEvent.keyboard("M");
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  await userEvent.keyboard("ost days{Enter}");
  await expect.element(button("Most days")).toHaveFocus();
});

test("a deleted category's place is taken by the one after it, or the one before the last", async () => {
  const { answers } = smallPlan([
    groceries,
    dining,
    { id: "transit", name: "Transit" },
    { id: "gifts", name: "Gifts" },
  ]);
  slowly(answers, "DELETE /api/plans/p1/categories/:categoryId");
  await showScreen(Screen, { at: `/${thisMonth}`, answers });
  for (const [name, next] of [
    ["Transit", "Gifts"],
    ["Gifts", "Dining out"],
  ] as const) {
    await press(button(name));
    await choose(button(`Change ${name}`), "Delete");
    await press(page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }));
    await expect.element(button(name)).not.toBeInTheDocument();
    await expect.element(button(next)).toHaveFocus();
  }
});

test("the arrow keys go from category to category, however one was opened", async () => {
  const { groups } = smallPlan([groceries, dining]);
  // In a group of its own, so the arrows cross from one group to the next.
  const plan = smallPlan([groceries, dining]);
  plan.groups.push({ ...groups[0]!, id: "later", name: "Later", categories: [{ id: "gifts", name: "Gifts" }] });
  await showScreen(Screen, { at: `/${thisMonth}`, answers: plan.answers });

  // From a category's name, to the next one's amount, ready to be typed over.
  await userEvent.click(button("Groceries"));
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(field("Dining out")).toHaveFocus();
  await expect.element(region("Dining out")).toBeVisible();
  await userEvent.keyboard("25{ArrowDown}");
  await expect.element(field("Gifts")).toHaveFocus();
  await expect.element(field("Dining out")).toHaveValue("$25.00");

  // From an empty part of a row, which leaves nothing in focus, and after Escape.
  await userEvent.click(button("Dining out"));
  (document.activeElement as HTMLElement).blur();
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(field("Groceries")).toHaveFocus();
  await userEvent.keyboard("{Escape}{ArrowDown}");
  await expect.element(field("Dining out")).toHaveFocus();

  // The first and last stay where they are, still ready for an amount.
  await userEvent.click(field("Groceries"));
  await userEvent.keyboard("10{ArrowUp}");
  await expect.element(field("Groceries")).toHaveFocus();
  await userEvent.keyboard("15{ArrowDown}");
  await expect.element(field("Groceries")).toHaveValue("$15.00");

  // In a list that's open over the plan, the arrows are the list's.
  await userEvent.click(page.getByRole("button", { name: /^Dining out: .* available/ }));
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await expect.element(field("Gifts")).not.toHaveFocus();
});

test("the months beside the open one load in the background, and after a change only once opened", async () => {
  const { asked } = await open();
  const read = (month: string) => `GET /api/plans/p1/months/${month}`;
  const [before, next] = [addMonths(thisMonth, -1), addMonths(thisMonth, 1)];
  const months = () => asked.filter((a) => a.startsWith("GET") && a.includes("/months/"));
  await expect.poll(months).toEqual([read(thisMonth), read(before), read(next)]);

  asked.length = 0;
  await userEvent.click(field("Groceries"));
  await userEvent.keyboard("300{Enter}");
  await expect.poll(months).toEqual([read(thisMonth)]);
  // Longer than the months beside take to be asked for.
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(months()).toEqual([read(thisMonth)]);

  await userEvent.click(coin().getByRole("link").nth(1));
  await expect.element(page.getByRole("button", { name: /^Groceries: \$300\.00 available/ })).toBeVisible();
  expect(months()).toContain(read(next));
});

test("offline, a month that isn't saved says so, and loads once back online", async () => {
  const { asked } = await open();
  await press(button("Groceries"));
  await expect.element(region("Groceries")).toBeVisible();
  const later = addMonths(thisMonth, 2);
  const next = (month: Month) => page.getByRole("link", { name: monthLabel(month), exact: true });
  const unsaved = page.getByText("Not saved on this device.");
  await expect.poll(() => asked).toContain(`GET /api/plans/p1/months/${addMonths(thisMonth, 1)}`);
  setConnection("offline");
  onlineManager.setOnline(false);
  try {
    // The month beside was loaded ahead, so only the one after it is missing.
    await userEvent.click(next(addMonths(thisMonth, 1)));
    await expect.element(field("Groceries")).toBeVisible();
    // Only the two lists in the open category's details say so: they load with the month, not ahead of it.
    await expect.poll(() => unsaved.elements().length).toBe(2);
    await expect.poll(() => region("Groceries").getByText("Not saved on this device.").elements().length).toBe(2);
    await userEvent.click(next(later));
    await expect.element(unsaved).toBeVisible();
    // Nothing looks like it's still loading: not the categories or the open one's details.
    expect(document.querySelector("[aria-busy=true]")).toBeNull();
    await expect.element(page.getByText("Groceries", { exact: true })).not.toBeInTheDocument();
    await expect.element(next(addMonths(thisMonth, 1))).toBeVisible();
    setConnection("online");
    onlineManager.setOnline(true);
    await expect.element(field("Groceries")).toBeVisible();
    await expect.element(region("Groceries")).toBeVisible();
    await expect.element(unsaved).not.toBeInTheDocument();
  } finally {
    onlineManager.setOnline(true);
  }
});

test("offline, a category's past months and transactions that aren't saved say so, and load once back online", async () => {
  await open();
  await press(button("Groceries"));
  const unsaved = (name: string) => region(name).getByText("Not saved on this device.");
  const transactions = `Transactions in ${monthLabel(thisMonth).split(" ")[0]}`;
  await expect.element(region(transactions).getByText("None")).toBeVisible();
  setConnection("offline");
  onlineManager.setOnline(false);
  try {
    await press(button("Dining out"));
    // The last category's months don't pass for this one's.
    await expect.element(unsaved("Spent by month")).toBeVisible();
    await expect.element(unsaved(transactions)).toBeVisible();
    expect(region("Dining out").element().querySelector("[aria-busy=true]")).toBeNull();
    // What's saved still shows.
    await press(button("Groceries"));
    await expect.element(region(transactions).getByText("None")).toBeVisible();
    await expect.element(unsaved("Spent by month")).not.toBeInTheDocument();
    await press(button("Dining out"));
    setConnection("online");
    onlineManager.setOnline(true);
    await expect.element(region(transactions).getByText("None")).toBeVisible();
    await expect.element(unsaved("Spent by month")).not.toBeInTheDocument();
  } finally {
    setConnection("online");
    onlineManager.setOnline(true);
  }
});

test("on a phone, a long amount fits, in columns as wide in every row", async () => {
  await page.viewport(390, 800);
  await open();
  const box = (name: string) => field(name).element().getBoundingClientRect();
  expect(box("Groceries").width).toBe(90);
  await userEvent.click(field("Groceries"));
  await userEvent.keyboard("123456.78{Enter}");
  await expect.element(field("Groceries")).toHaveValue("$123,456.78");
  await expect.poll(() => box("Groceries").width).toBeGreaterThan(90);
  expect(box("Dining out")).toMatchObject({ x: box("Groceries").x, width: box("Groceries").width });
  const { scrollWidth, clientWidth } = field("Groceries").element();
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
});

test("on a small phone, a category's name never breaks inside a word, and one that's too long is cut off", async () => {
  await page.viewport(320, 700);
  await open([groceries, { id: "car", name: "Car maintenance" }, { id: "long", name: "Telecommunications" }]);
  const name = (text: string) => page.getByText(text, { exact: true }).element();
  /** How many lines a word is on. */
  const lines = (text: string, word: string) => {
    const range = document.createRange();
    const node = name(text).firstChild!;
    range.setStart(node, text.indexOf(word));
    range.setEnd(node, text.indexOf(word) + word.length);
    return new Set([...range.getClientRects()].map((r) => r.top)).size;
  };
  const cutOff = (text: string) => name(text).scrollWidth > name(text).clientWidth;
  expect(lines("Groceries", "Groceries")).toBe(1);
  expect(lines("Car maintenance", "maintenance")).toBe(1);
  expect(lines("Telecommunications", "Telecommunications")).toBe(1);
  expect([cutOff("Groceries"), cutOff("Car maintenance"), cutOff("Telecommunications")]).toEqual([false, false, true]);
});

test("a category's transactions have each date on one line, with the payees lined up", async () => {
  const line = (payee: string, day: string) => ({
    lineId: payee,
    transactionId: payee,
    date: `${thisMonth}-${day}`,
    accountId: "a1",
    account: "Chequing",
    payee,
    memo: null,
    category: "Groceries",
    amount: -10_00,
  });
  const lines = [line("Costco", "28"), line("Bakery", "28"), line("Fruit stand", "04")];
  const { answers } = smallPlan([groceries]);
  await showScreen(Screen, {
    at: `/${thisMonth}`,
    answers: { ...answers, "GET /api/plans/p1/reports/lines": () => ({ lines, more: false }) },
  });
  await press(button("Groceries"));
  const box = (el: Element) => el.getBoundingClientRect();
  const link = (name: string) => page.getByRole("link", { name, exact: true });
  await expect.element(link("Costco")).toBeVisible();
  const date = link("Costco").element().previousElementSibling!;
  expect(box(date).height).toBeLessThan(1.5 * parseFloat(getComputedStyle(date).lineHeight));
  // Bakery's date is the same as the one above, so it isn't shown again.
  expect(box(link("Bakery").element()).x).toBe(box(link("Costco").element()).x);
  expect(box(link("Fruit stand").element()).x).toBe(box(link("Costco").element()).x);
});

/** A plan's month with some of its figures changed. */
function withFigures(figures: Partial<MonthView>) {
  const { answers } = smallPlan([groceries]);
  const month = "GET /api/plans/p1/months/:month";
  const view = answers[month] as (asked: Asked) => MonthView;
  return { ...answers, [month]: (asked: Asked) => ({ ...view(asked), ...figures }) };
}

/** What the link to what needs a category asks Accounts for. */
function categorizeLink() {
  const link = page.getByRole("link", { name: /^Categorize/ }).element() as HTMLAnchorElement;
  const { pathname, searchParams } = new URL(link.href);
  expect(pathname).toBe("/plans/p1/accounts");
  return { view: searchParams.get("view"), categories: JSON.parse(searchParams.get("categories")!) as unknown };
}

test("spending without a category shows what was spent, and nothing as available", async () => {
  const answers = withFigures({
    uncategorised: -42_50,
    uncategorisedAvailable: 4957_50,
    needCategory: { count: 2, total: cents(4957_50) },
  });
  await showScreen(Screen, { at: `/${thisMonth}`, answers });
  await expect.element(region("Needs a category")).toMatchTextContent(/\$42\.50 spent$/);
  await expect.element(page.getByText(/4,957/)).not.toBeInTheDocument();
  // A phone has no Spent column, so the row says what the amount is.
  await page.viewport(400, 900);
  await expect.element(region("Needs a category")).toMatchTextContent(/\$42\.50 spent$/);
  await expect.element(page.getByText(/4,957/)).not.toBeInTheDocument();
  // It's in the middle of the row, beside both the name and the link under it.
  const middle = (element: Element) => {
    const { top, height } = element.getBoundingClientRect();
    return top + height / 2;
  };
  const row = region("Needs a category");
  const amount = row.getByText(/spent$/).element().parentElement!;
  expect(Math.abs(middle(amount) - middle(row.element()))).toBeLessThan(1);
});

test("a month with only money in to categorize has the row too, without an amount", async () => {
  const answers = withFigures({
    uncategorisedAvailable: 5000_00,
    needCategory: { count: 1, total: cents(5000_00) },
  });
  await showScreen(Screen, { at: `/${thisMonth}`, answers });
  await expect.element(region("Needs a category")).toMatchTextContent(/^Needs a categoryCategorize 1\stransaction$/);
  await expect.element(page.getByText(/1 transaction needs a category/)).not.toBeInTheDocument();
  expect(categorizeLink()).toEqual({ view: "all", categories: [NEEDS_CATEGORY] });
});

test("a month whose only spending to categorize is in another month has a reminder, and no row", async () => {
  const answers = withFigures({ needCategory: { count: 1, total: cents(-42_50) } });
  await showScreen(Screen, { at: `/${thisMonth}`, answers });
  await expect.element(page.getByText(/^1 transaction needs a category\. Categorize$/)).toBeVisible();
  await expect.element(region("Needs a category")).not.toBeInTheDocument();
  expect(categorizeLink()).toEqual({ view: "all", categories: [NEEDS_CATEGORY] });
});

test("the reminder doesn't show money in with purchases taken off it", async () => {
  const answers = withFigures({ needCategory: { count: 2, total: cents(4957_50) } });
  await showScreen(Screen, { at: `/${thisMonth}`, answers });
  await expect.element(page.getByText(/^2 transactions need a category\. Categorize$/)).toBeVisible();
  await expect.element(page.getByText(/4,957/)).not.toBeInTheDocument();
});

test("on a phone, the money waiting for a job is between the keys, as it will be left by what's typed, and fits", async () => {
  await page.viewport(361, 800);
  await open();
  const keys = page.getByRole("group", { name: "Amount keys" });
  const fits = () => {
    const [bar, save] = [keys.element(), keys.getByRole("button", { name: "Save" }).element()];
    expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth);
    expect(save.getBoundingClientRect().right).toBeLessThanOrEqual(361);
  };
  await userEvent.click(field("Groceries"));
  await expect.element(keys.getByText("$1,000.00")).toBeVisible();
  await expect.element(keys.getByText("to assign")).toBeVisible();
  fits();
  await userEvent.keyboard("300");
  await expect.element(keys.getByText("$700.00")).toBeVisible();
  await expect.element(keys.getByText("will be left")).toBeVisible();
  fits();
  await userEvent.click(keys.getByRole("button", { name: "Next" }));
  await expect.element(field("Dining out")).toHaveFocus();
  await expect.element(keys.getByText("$700.00")).toBeVisible();
  await expect.element(keys.getByText("to assign")).toBeVisible();

  // Under what a sum comes to as well, with its word on the same line.
  await userEvent.keyboard("500+300");
  await expect.element(keys.getByText("$800.00")).toBeVisible();
  const left = keys.getByText("−$100.00");
  await expect.element(left).toBeVisible();
  const word = keys.getByText("left", { exact: true });
  expect(word.element().getBoundingClientRect().top).toBeLessThan(left.element().getBoundingClientRect().bottom);
  fits();
  await userEvent.click(keys.getByRole("button", { name: "Save" }));
  await userEvent.click(field("Dining out"));
  await expect.element(keys.getByText("−$100.00")).toBeVisible();
  await expect.element(keys.getByText("over-assigned")).toBeVisible();
  fits();
});

const hideDialog = () => page.getByRole("dialog");
const inHidden = page.getByText(/available in hidden categories$/);

async function assignTo(name: string, amount: string) {
  await userEvent.click(field(name));
  await userEvent.keyboard(`${amount}{Enter}`);
  await expect.element(field(name)).toHaveValue(`$${amount}.00`);
}

test("hiding a category with money says how much, and the plan says what's in hidden ones", async () => {
  const { answers } = smallPlan([groceries, dining, { id: "gifts", name: "Gifts" }]);
  slowly(answers, "PATCH /api/plans/p1/categories/:categoryId");
  await showScreen(Screen, { at: `/${thisMonth}`, answers });
  await assignTo("Dining out", "300");
  await press(button("Dining out"));
  await choose(button("Change Dining out"), "Hide");
  await expect.element(hideDialog()).toMatchTextContent(/Dining out has \$300\.00 available\./);
  await press(hideDialog().getByRole("button", { name: "Hide", exact: true }));
  await expect.element(field("Dining out")).not.toBeInTheDocument();
  await expect.element(inHidden).toMatchTextContent(/^\$300\.00/);
  await expect.element(button("Gifts")).toHaveFocus();
  // With their rows there, the amounts are too.
  await press(button("Show hidden categories (1)"));
  await expect.element(inHidden).not.toBeInTheDocument();

  // Without money there's nothing to ask.
  await press(button("Gifts"));
  await choose(button("Change Gifts"), "Hide");
  await press(button("Leave out hidden categories"));
  await expect.element(button("Show hidden categories (2)")).toBeInTheDocument();
  await expect.element(hideDialog()).not.toBeInTheDocument();
});

test("a hidden category's money can go back to waiting for a job first", async () => {
  await open();
  await assignTo("Dining out", "300");
  await press(button("Dining out"));
  await choose(button("Change Dining out"), "Hide");
  await press(hideDialog().getByRole("button", { name: "Move $300.00 and hide" }));
  await expect.element(field("Dining out")).not.toBeInTheDocument();
  await expect.element(coin()).toMatchTextContent(/\$1,000\.00/);
  await expect.element(inHidden).not.toBeInTheDocument();
});

test("a hidden group's money can all go to a category in another group first", async () => {
  const plan = smallPlan([groceries, dining]);
  plan.groups.push({ id: "later", name: "Later", hidden: false, categories: [{ id: "gifts", name: "Gifts" }] });
  slowly(plan.answers, "PATCH /api/plans/p1/groups/:groupId");
  await showScreen(Screen, { at: `/${thisMonth}`, answers: plan.answers });
  await assignTo("Groceries", "100");
  await assignTo("Dining out", "200");
  await choose(button("Everyday"), "Hide");
  await press(hideDialog().getByRole("button", { name: /Move the money to/ }));
  await press(page.getByRole("option", { name: /Gifts/ }));
  await press(hideDialog().getByRole("button", { name: "Move $300.00 and hide" }));
  await expect.element(button("Everyday")).not.toBeInTheDocument();
  await expect.element(field("Gifts")).toHaveValue("$300.00");
  await expect.element(inHidden).not.toBeInTheDocument();
  await expect.element(button("Later")).toHaveFocus();
});
