import { describe, expect, it } from "vitest";
import type { AccountSummary } from "../lib/plan";
import type { RegisterTransaction } from "../lib/register";
import type { ScheduledItem } from "../lib/scheduled";
import {
  buildDraft,
  checkSplit,
  draftFrom,
  draftFromScheduled,
  hasChanged,
  hasTyped,
  isScheduled,
  lineAmountFrom,
  newDraft,
  scheduleBody,
  rowLabels,
  scheduleTakesCategory,
  signedAmountText,
  signedLineText,
  startSplit,
  stopSplit,
  withSignedAmount,
} from "./transactionForm";

const account = (id: string, onBudget = true) => ({ id, name: id, onBudget, closed: false }) as AccountSummary;
const accounts = [account("chequing"), account("visa"), account("tfsa", false)];

const row = (fields: Partial<RegisterTransaction>): RegisterTransaction =>
  ({
    id: "t1",
    accountId: "chequing",
    date: "2026-12-09",
    amount: -31265,
    payee: "Costco",
    memo: null,
    status: "posted",
    cleared: "cleared",
    needsReview: false,
    source: "manual",
    transferAccountId: null,
    transferTransactionId: null,
    transferLines: [],
    lines: [{ id: "l1", transactionId: "t1", categoryId: "groceries", amount: -31265, memo: null }],
    ...fields,
  }) as RegisterTransaction;

describe("buildDraft", () => {
  it("makes an outflow negative and an inflow positive", () => {
    const draft = {
      ...newDraft("chequing", "2026-12-14"),
      payee: " Costco ",
      amount: "312.65",
      categoryId: "groceries",
    };
    expect(buildDraft(draft, accounts, "CAD")).toMatchObject({
      ok: true,
      body: {
        accountId: "chequing",
        payee: "Costco",
        cleared: "uncleared",
        lines: [{ categoryId: "groceries", amount: -31265 }],
      },
    });
    expect(buildDraft({ ...draft, direction: "inflow" }, accounts, "CAD")).toMatchObject({
      body: { lines: [{ amount: 31265 }] },
    });
  });

  it("takes math in amounts", () => {
    const draft = { ...newDraft("chequing", "2026-12-14"), amount: "20 + 4.50" };
    expect(buildDraft(draft, accounts, "CAD")).toMatchObject({ body: { lines: [{ amount: -2450 }] } });
  });

  it("says what to fix", () => {
    const draft = newDraft("chequing", "2026-12-14");
    expect(buildDraft(draft, accounts, "CAD")).toEqual({ ok: false, problem: "Type the amount, such as 12.50." });
    expect(buildDraft({ ...draft, amount: "12..5" }, accounts, "CAD")).toMatchObject({
      ok: false,
      problem: expect.stringContaining('"12..5"'),
    });
    expect(buildDraft({ ...draft, accountId: "" }, accounts, "CAD")).toEqual({
      ok: false,
      problem: "Choose an account.",
    });
  });

  it("leaves categories off a tracking account's transactions", () => {
    const draft = { ...newDraft("tfsa", "2026-12-14"), amount: "100", categoryId: "groceries" };
    expect(buildDraft(draft, accounts, "CAD")).toMatchObject({ body: { lines: [{ categoryId: null }] } });
  });

  it("starts a split with the amount as its total and the category on the first line", () => {
    const split = startSplit({ ...newDraft("chequing", "2026-12-14"), categoryId: "groceries", amount: "100" });
    expect(split).toMatchObject({
      split: true,
      amount: "100",
      lines: [
        { categoryId: "groceries", amount: "" },
        { categoryId: null, amount: "" },
      ],
    });
    expect(checkSplit(split, "CAD")).toEqual({ kind: "left", amount: 10000 });
  });

  it("builds a split whose lines add up to its total, in the transaction's direction", () => {
    const split = startSplit({ ...newDraft("chequing", "2026-12-14"), categoryId: "groceries", amount: "100" });
    split.lines[0] = { ...split.lines[0]!, amount: "80" };
    split.lines[1] = { ...split.lines[1]!, categoryId: "household", amount: "20", memo: " soap " };
    split.lines.push({ key: "blank", categoryId: null, amount: "", memo: "" });
    expect(checkSplit(split, "CAD")).toEqual({ kind: "matches" });
    expect(buildDraft(split, accounts, "CAD")).toMatchObject({
      body: {
        lines: [
          { categoryId: "groceries", amount: -8000, memo: null },
          { categoryId: "household", amount: -2000, memo: "soap" },
        ],
      },
    });
  });

  it("refuses a split whose lines don't add up to its total", () => {
    const split = startSplit({ ...newDraft("chequing", "2026-12-14"), categoryId: "groceries", amount: "100" });
    split.lines[0] = { ...split.lines[0]!, amount: "80" };
    split.lines[1] = { ...split.lines[1]!, categoryId: "household", amount: "25" };
    expect(checkSplit(split, "CAD")).toEqual({ kind: "over", amount: 500 });
    expect(buildDraft(split, accounts, "CAD")).toEqual({
      ok: false,
      problem: "The lines add up to $105.00, but the total is $100.00.",
    });
    expect(buildDraft({ ...split, amount: "" }, accounts, "CAD")).toEqual({ ok: false, problem: "Type the total." });
  });

  it("asks for an amount on a split line that has a category", () => {
    const split = startSplit({ ...newDraft("chequing", "2026-12-14"), amount: "80" });
    split.lines[0] = { ...split.lines[0]!, amount: "80" };
    split.lines[1] = { ...split.lines[1]!, categoryId: "household" };
    expect(buildDraft(split, accounts, "CAD")).toEqual({
      ok: false,
      problem: "Type an amount on line 2 of the split.",
    });
  });

  it("reads a split line's sign as money in or out, and shows it only on a line that goes the other way", () => {
    expect(lineAmountFrom("outflow", "80")).toBe("80");
    expect(lineAmountFrom("outflow", "-80")).toBe("80");
    expect(lineAmountFrom("outflow", "+5.00")).toBe("-5.00");
    expect(lineAmountFrom("inflow", "+80")).toBe("80");
    expect(lineAmountFrom("inflow", "−5.00")).toBe("-5.00");
    for (const direction of ["outflow", "inflow"] as const) {
      for (const amount of ["80.00", "-5.00", ""])
        expect(lineAmountFrom(direction, signedLineText(direction, amount))).toBe(amount);
    }
    expect(signedLineText("outflow", "-5.00")).toBe("+5.00");
  });

  it("builds a transfer, with a category only when it crosses into tracking", () => {
    const transfer = {
      ...newDraft("chequing", "2026-12-14"),
      kind: "transfer" as const,
      toAccountId: "visa",
      amount: "1500",
      categoryId: "groceries",
    };
    expect(buildDraft(transfer, accounts, "CAD")).toMatchObject({
      body: { fromAccountId: "chequing", toAccountId: "visa", amount: 150000, categoryId: null },
    });
    expect(buildDraft({ ...transfer, toAccountId: "tfsa", categoryId: null }, accounts, "CAD")).toMatchObject({
      ok: false,
      problem: "Choose a category for money moving to or from tfsa.",
    });
    expect(buildDraft({ ...transfer, toAccountId: "chequing" }, accounts, "CAD")).toEqual({
      ok: false,
      problem: "Choose two different accounts.",
    });
    expect(buildDraft({ ...transfer, amount: "-5" }, accounts, "CAD")).toEqual({
      ok: false,
      problem: "Transfer an amount above $0.00.",
    });
  });
});

describe("scheduling", () => {
  const today = "2026-12-14";
  const item: ScheduledItem = {
    id: "s1",
    accountId: "chequing",
    transferAccountId: null,
    frequency: "monthly",
    nextDate: "2027-01-01",
    amount: -180000,
    payee: "Hollyburn",
    memo: null,
    lines: [{ id: "sl1", categoryId: "groceries", amount: -180000, memo: null }],
  };
  const body = (draft: ReturnType<typeof newDraft>) => {
    const built = buildDraft(draft, accounts, "CAD");
    if (!built.ok) throw new Error(built.problem);
    return scheduleBody(built, draft.repeat);
  };

  it("schedules what repeats or is still to come, and nothing already entered", () => {
    expect(isScheduled(newDraft("chequing", today), today)).toBe(false);
    expect(isScheduled(newDraft("chequing", "2026-12-15"), today)).toBe(true);
    expect(isScheduled({ ...newDraft("chequing", today), repeat: "weekly" }, today)).toBe(true);
    expect(isScheduled({ ...newDraft("chequing", "2026-12-15"), id: "t1" }, today)).toBe(false);
  });

  it("round-trips a scheduled transaction", () => {
    const draft = draftFromScheduled(item, "CAD");
    expect(draft).toMatchObject({ id: null, scheduledId: "s1", date: "2027-01-01", repeat: "monthly" });
    expect(isScheduled(draft, "2027-02-01")).toBe(true);
    expect(body(draft)).toEqual({
      accountId: "chequing",
      frequency: "monthly",
      date: "2027-01-01",
      payee: "Hollyburn",
      memo: null,
      lines: [{ categoryId: "groceries", amount: -180000, memo: undefined }],
    });
  });

  it("schedules a transfer from the account the money leaves", () => {
    const into = draftFromScheduled(
      {
        ...item,
        accountId: "visa",
        transferAccountId: "chequing",
        amount: 50000,
        payee: null,
        lines: [{ id: "l", categoryId: null, amount: 50000, memo: null }],
      },
      "CAD",
    );
    expect(body(into)).toMatchObject({
      accountId: "chequing",
      transferAccountId: "visa",
      lines: [{ categoryId: null, amount: -50000 }],
    });
  });

  it("keeps a scheduled transfer's split, whichever way the money goes", () => {
    const split = (sign: 1 | -1) => [
      { id: "a", categoryId: "groceries", amount: sign * 1500, memo: null },
      { id: "b", categoryId: "dining", amount: sign * 2500, memo: null },
    ];
    const transfer = (accountId: string, transferAccountId: string, sign: 1 | -1) =>
      body(
        draftFromScheduled(
          { ...item, payee: null, accountId, transferAccountId, amount: sign * 4000, lines: split(sign) },
          "CAD",
        ),
      );
    const lines = [
      { categoryId: "groceries", amount: -1500 },
      { categoryId: "dining", amount: -2500 },
    ];
    const saved = { accountId: "chequing", transferAccountId: "tfsa", lines };
    const taken = { accountId: "tfsa", transferAccountId: "chequing", lines };
    expect(transfer("chequing", "tfsa", -1)).toMatchObject(saved);
    expect(transfer("tfsa", "chequing", 1)).toMatchObject(saved);
    expect(transfer("tfsa", "chequing", -1)).toMatchObject(taken);
  });
});

describe("draftFrom", () => {
  it("round-trips an ordinary transaction", () => {
    const draft = draftFrom(row({}), "CAD");
    expect(draft).toMatchObject({
      id: "t1",
      direction: "outflow",
      amount: "312.65",
      categoryId: "groceries",
      cleared: true,
      split: false,
    });
    expect(buildDraft(draft, accounts, "CAD")).toMatchObject({
      body: { cleared: "cleared", lines: [{ categoryId: "groceries", amount: -31265 }] },
    });
  });

  it("holds what was opened as it would be saved, whatever is typed after", () => {
    const lines = [
      { id: "a", transactionId: "t1", categoryId: "groceries", amount: -9000, memo: null, shared: null },
      { id: "b", transactionId: "t1", categoryId: null, amount: 1000, memo: "return", shared: null },
    ];
    for (const t of [row({}), row({ cleared: "reconciled", payee: null }), row({ amount: -8000, lines })]) {
      const draft = draftFrom(t, "CAD");
      expect(buildDraft(draft, accounts, "CAD")).toMatchObject({ body: draft.opened!.transaction! });
      expect({ ...draft, amount: "1.00", memo: "Mine" }.opened).toEqual(draft.opened);
    }
    const transfer = draftFrom(row({ transferAccountId: "visa", lines: [] }), "CAD");
    expect(buildDraft(transfer, accounts, "CAD")).toMatchObject({ body: transfer.opened!.transfer! });
    expect(newDraft("chequing", "2026-12-14").opened).toBeNull();
  });

  it("round-trips a split, including a line going the other way", () => {
    const lines = [
      { id: "a", transactionId: "t1", categoryId: "groceries", amount: -9000, memo: null, shared: null },
      { id: "b", transactionId: "t1", categoryId: "refunds", amount: 1000, memo: "return", shared: null },
    ];
    const draft = draftFrom(row({ amount: -8000, lines }), "CAD");
    expect(draft.lines.map((l) => l.amount)).toEqual(["90.00", "-10.00"]);
    expect(buildDraft(draft, accounts, "CAD")).toMatchObject({
      body: {
        lines: [
          { id: "a", amount: -9000 },
          { id: "b", amount: 1000, memo: "return" },
        ],
      },
    });
  });

  it("works in the plan's currency: whole yen", () => {
    const draft = draftFrom(row({ amount: -31265 }), "JPY");
    expect(draft.amount).toBe("31265");
    expect(buildDraft({ ...draft, amount: "1,200" }, accounts, "JPY")).toMatchObject({
      body: { lines: [{ amount: -1200 }] },
    });
    expect(buildDraft({ ...draft, amount: "" }, accounts, "JPY")).toEqual({
      ok: false,
      problem: "Type the amount, such as 1250.",
    });
  });

  it("reads a transfer's accounts from either side, and its category from the budget side", () => {
    const into = draftFrom(
      row({
        accountId: "tfsa",
        amount: 50000,
        transferAccountId: "chequing",
        transferLines: [{ id: "l1", categoryId: "savings", amount: -50000, memo: null }],
        lines: [],
      }),
      "CAD",
    );
    expect(into).toMatchObject({
      kind: "transfer",
      accountId: "chequing",
      toAccountId: "tfsa",
      amount: "500.00",
      categoryId: "savings",
    });
  });

  it("keeps a transfer's split, opened from either side", () => {
    const lines = [
      { id: "a", transactionId: "t1", categoryId: "groceries", amount: -1500, memo: null, shared: null },
      { id: "b", transactionId: "t1", categoryId: "dining", amount: -2500, memo: "June", shared: null },
    ];
    const out = draftFrom(row({ amount: -4000, transferAccountId: "tfsa", lines }), "CAD");
    const into = draftFrom(
      row({
        accountId: "tfsa",
        amount: 4000,
        transferAccountId: "chequing",
        transferLines: lines,
        lines: [{ ...lines[0]!, id: "c", categoryId: null, amount: 4000 }],
      }),
      "CAD",
    );
    for (const draft of [out, into]) {
      expect(draft).toMatchObject({ kind: "transfer", split: true, direction: "outflow", categoryId: null });
      expect(draft.lines.map((l) => l.amount)).toEqual(["15.00", "25.00"]);
      expect(buildDraft(draft, accounts, "CAD")).toMatchObject({ body: draft.opened!.transfer! });
      expect(buildDraft({ ...draft, memo: "Savings" }, accounts, "CAD")).toMatchObject({
        kind: "transfer",
        body: {
          fromAccountId: "chequing",
          toAccountId: "tfsa",
          amount: 4000,
          memo: "Savings",
          lines: [
            { id: "a", categoryId: "groceries", amount: -1500 },
            { id: "b", categoryId: "dining", amount: -2500, memo: "June" },
          ],
        },
      });
    }
    expect(buildDraft({ ...out, amount: "50" }, accounts, "CAD")).toEqual({
      ok: false,
      problem: "The lines add up to $40.00, but the total is $50.00.",
    });
    const missing = out.lines.map((l, i) => (i === 1 ? { ...l, categoryId: null } : l));
    expect(buildDraft({ ...out, lines: missing }, accounts, "CAD")).toEqual({
      ok: false,
      problem: "Choose a category on line 2 of the split.",
    });
  });
});

describe("inline amounts", () => {
  it("keeps the direction unless the amount starts with a sign", () => {
    const purchase = draftFrom(row({}), "CAD");
    expect(signedAmountText(purchase)).toBe("-312.65");
    expect(withSignedAmount(purchase, "12.50")).toMatchObject({ direction: "outflow", amount: "12.50" });
    expect(withSignedAmount(purchase, "+12.50")).toMatchObject({ direction: "inflow", amount: "12.50" });
    expect(withSignedAmount(draftFrom(row({ amount: 5000 }), "CAD"), "−20")).toMatchObject({
      direction: "outflow",
      amount: "20",
    });
  });

  it("gives a transfer's amount no sign, from either side", () => {
    for (const amount of [15000, -15000]) {
      const transfer = draftFrom(row({ amount, transferAccountId: "visa", lines: [] }), "CAD");
      expect(signedAmountText(transfer)).toBe("150.00");
    }
  });
});

describe("rowLabels", () => {
  const names = (id: string) => id;
  const onBudget = (id: string) => id !== "tfsa";
  const isIncome = (id: string) => id === "income";
  it("names transfers by their other account", () => {
    expect(
      rowLabels(row({ amount: 150000, transferAccountId: "chequing", lines: [] }), names, names, onBudget, isIncome),
    ).toEqual({
      payee: "Transfer from chequing",
      category: { kind: "name", text: "Transfer" },
    });
    const lines = [row({}).lines[0]!, { ...row({}).lines[0]!, id: "l2" }];
    expect(rowLabels(row({ transferAccountId: "tfsa", lines }), names, names, onBudget, isIncome)).toMatchObject({
      payee: "Transfer to tfsa",
      category: { kind: "name", text: "Split" },
      lines: [{ id: "l1" }, { id: "l2" }],
    });
  });

  it("asks for the category of a transfer to a tracking account, on its budget side only", () => {
    const none = [{ ...row({}).lines[0]!, categoryId: null }];
    const category = (accountId: string, transferAccountId: string) =>
      rowLabels(row({ accountId, transferAccountId, lines: none }), names, names, onBudget, isIncome).category;
    expect(category("chequing", "tfsa")).toEqual({ kind: "needs" });
    expect(category("tfsa", "chequing")).toEqual({ kind: "name", text: "Transfer" });
    expect(category("chequing", "visa")).toEqual({ kind: "name", text: "Transfer" });
  });

  it("shows splits, missing categories, and nothing for tracking accounts", () => {
    const lines = [row({}).lines[0]!, { ...row({}).lines[0]!, id: "l2" }];
    expect(rowLabels(row({ lines }), names, names, onBudget, isIncome).category).toEqual({
      kind: "name",
      text: "Split",
    });
    const partly = row({ lines: [lines[0]!, { ...lines[1]!, categoryId: null, memo: "soap" }] });
    expect(rowLabels(partly, names, names, onBudget, isIncome).lines).toEqual([
      { id: "l1", category: { kind: "name", text: "groceries" }, memo: null, amount: -31265 },
      { id: "l2", category: { kind: "needs" }, memo: "soap", amount: -31265 },
    ]);
    const none = row({ lines: [{ ...row({}).lines[0]!, categoryId: null }] });
    expect(rowLabels(none, names, names, onBudget, isIncome).category).toEqual({ kind: "needs" });
    expect(rowLabels(none, names, names, () => false, isIncome).category).toEqual({ kind: "none" });
  });

  it("doesn't call a starting balance that's owed income", () => {
    const category = (payee: string, amount: number, categoryId = "income") =>
      rowLabels(
        row({ payee, amount, lines: [{ ...row({}).lines[0]!, categoryId, amount }] }),
        names,
        names,
        onBudget,
        isIncome,
      ).category;
    expect(category("Starting balance", -80000)).toEqual({ kind: "name", text: "Starting balance" });
    // As YNAB writes it.
    expect(category("Starting Balance", -80000)).toEqual({ kind: "name", text: "Starting balance" });
    expect(category("Starting balance", 80000)).toEqual({ kind: "name", text: "income" });
    expect(category("Balance adjustment", -80000)).toEqual({ kind: "name", text: "income" });
    // One given a category of its own keeps it.
    expect(category("Starting balance", -80000, "old debt")).toEqual({ kind: "name", text: "old debt" });
  });
});

describe("scheduleTakesCategory", () => {
  it("is true for what's scheduled in a budget account, and a transfer with a tracking account either way", () => {
    const takes = (accountId: string, transferAccountId: string | null) =>
      scheduleTakesCategory({ accountId, transferAccountId }, (id) => id !== "tfsa");
    expect([takes("chequing", null), takes("chequing", "tfsa"), takes("tfsa", "chequing")]).toEqual([true, true, true]);
    expect([takes("tfsa", null), takes("chequing", "visa")]).toEqual([false, false]);
  });
});

describe("hasTyped", () => {
  const blank = newDraft("chequing", "2026-12-14");
  const [line] = blank.lines;

  it.each([
    ["nothing", {}],
    ["spaces", { payee: " " }],
    [
      "another kind, account, date or direction",
      { kind: "transfer", toAccountId: "visa", date: "2026-12-13", direction: "inflow" },
    ],
    ["a split with nothing on its lines", { split: true }],
  ] as const)("doesn't count %s", (_, change) => {
    expect(hasTyped({ ...blank, ...change })).toBe(false);
  });

  it.each([
    ["an amount", { amount: "12.50" }],
    ["a payee", { payee: "Costco" }],
    ["a memo", { memo: "For the weekend" }],
    ["a category", { categoryId: "groceries" }],
    ["a split's line", { split: true, lines: [{ ...line!, amount: "5" }] }],
  ])("counts %s", (_, change) => {
    expect(hasTyped({ ...blank, ...change })).toBe(true);
  });
});

describe("hasChanged", () => {
  const opened = { ...newDraft("chequing", "2026-12-14"), id: "t1", amount: "12.50", payee: "Costco", lineId: "l1" };

  it("doesn't count one as it was opened, or a split started and stopped again", () => {
    expect(hasChanged({ ...opened }, opened)).toBe(false);
    expect(hasChanged(stopSplit(startSplit(opened)), opened)).toBe(false);
  });

  it.each([
    ["a memo", { memo: "For the weekend" }],
    ["an emptied payee", { payee: "" }],
    ["a date", { date: "2026-12-13" }],
    ["the cleared tick", { cleared: true }],
    ["a split's line", { split: true, lines: [{ ...opened.lines[0]!, amount: "5" }] }],
  ])("counts %s", (_, change) => {
    expect(hasChanged({ ...opened, ...change }, opened)).toBe(true);
  });
});
