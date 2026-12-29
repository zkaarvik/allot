import { expect, it } from "vitest";
import { describeChange, describeScheduleChange, type ScheduleLike, type TransactionLike } from "./transactionChange";

const line = { id: "l1", categoryId: "groceries", amount: -900, memo: null };
const before: TransactionLike = {
  accountId: "chequing",
  date: "2026-12-10",
  payeeId: "shop",
  memo: null,
  amount: -900,
  cleared: "uncleared",
  lines: [line],
};
const words = (after: Partial<TransactionLike>, from: Partial<TransactionLike> = {}) =>
  describeChange({ ...before, ...from }, { ...before, ...from, ...after }, "X");

it("names the one thing that changed", () => {
  expect(words({ memo: "Snacks" })).toBe("Changed the memo of X");
  expect(words({ amount: -800, lines: [{ ...line, amount: -800 }] })).toBe("Changed the amount of X");
  expect(words({ date: "2026-12-11" })).toBe("Changed the date of X");
  expect(words({ payeeId: null })).toBe("Changed the payee of X");
  expect(words({ accountId: "visa" })).toBe("Changed the account of X");
  expect(words({ lines: [{ ...line, categoryId: "dining" }] })).toBe("Changed the category of X");
});

it("lists several, in the form's order", () => {
  expect(words({ memo: "Snacks", date: "2026-12-11" })).toBe("Changed the date and memo of X");
  expect(words({ amount: -800, memo: "Snacks", lines: [{ ...line, categoryId: "dining", amount: -800 }] })).toBe(
    "Changed the category, memo and amount of X",
  );
});

it("says split when there are several lines, before or after", () => {
  const lines = [
    { ...line, amount: -500 },
    { ...line, id: "l2", amount: -400 },
  ];
  expect(words({ lines })).toBe("Changed the split of X");
  expect(words({ lines: [line] }, { lines })).toBe("Changed the split of X");
  expect(words({ lines: [lines[0]!, { ...lines[1]!, memo: "Fruit" }] }, { lines })).toBe("Changed the split of X");
  expect(words({ amount: -1000, lines: [lines[0]!, { ...lines[1]!, amount: -500 }] }, { lines })).toBe(
    "Changed the split and amount of X",
  );
  expect(words({ memo: "Snacks" }, { lines })).toBe("Changed the memo of X");
});

it("says when it was marked as cleared or not, but not when a new amount took a reconciled mark off", () => {
  expect(words({ cleared: "cleared" })).toBe("Marked X as cleared");
  expect(words({ cleared: "uncleared" }, { cleared: "reconciled" })).toBe("Marked X as not cleared");
  expect(words({ cleared: "cleared", memo: "Snacks" })).toBe("Changed the memo of X and marked it as cleared");
  expect(words({ cleared: "cleared", amount: -800 }, { cleared: "reconciled" })).toBe("Changed the amount of X");
});

it("names nothing when it was saved as it was", () => {
  expect(words({})).toBe("Changed X");
});

const rentLine = { categoryId: "rent", amount: -180_000, memo: null };
const rent: ScheduleLike = {
  accountId: "chequing",
  transferAccountId: null,
  frequency: "monthly",
  nextDate: "2027-01-01",
  payeeId: "landlord",
  memo: null,
  amount: -180_000,
  lines: [rentLine],
};
const scheduleWords = (after: Partial<ScheduleLike>, from: Partial<ScheduleLike> = {}) =>
  describeScheduleChange({ ...rent, ...from }, { ...rent, ...from, ...after }, "X");

it("names what changed in a scheduled one, and how often it repeats", () => {
  expect(scheduleWords({ memo: "Unit 4" })).toBe("Changed the memo of the scheduled X");
  expect(scheduleWords({ frequency: "weekly" })).toBe("Changed the repeat of the scheduled X");
  expect(scheduleWords({ nextDate: "2027-01-02", frequency: "weekly" })).toBe(
    "Changed the date and repeat of the scheduled X",
  );
  expect(scheduleWords({ lines: [{ ...rentLine, categoryId: "home" }] })).toBe(
    "Changed the category of the scheduled X",
  );
  expect(scheduleWords({ amount: -190_000, lines: [{ ...rentLine, amount: -190_000 }] })).toBe(
    "Changed the amount of the scheduled X",
  );
  expect(scheduleWords({})).toBe("Changed the scheduled X");
});

it("compares a scheduled split's lines by their place", () => {
  const lines = [
    { ...rentLine, amount: -100_000 },
    { ...rentLine, categoryId: "parking", amount: -80_000 },
  ];
  expect(scheduleWords({ memo: "Unit 4", lines: lines.map((l) => ({ ...l })) }, { lines })).toBe(
    "Changed the memo of the scheduled X",
  );
  expect(scheduleWords({ lines: [lines[0]!, { ...lines[1]!, categoryId: "home" }] }, { lines })).toBe(
    "Changed the split of the scheduled X",
  );
});

it("compares a scheduled transfer from the side the money leaves, whichever side it's stored from", () => {
  const transfer = { payeeId: null, accountId: "chequing", transferAccountId: "savings" };
  expect(scheduleWords({ transferAccountId: "tfsa" }, transfer)).toBe("Changed the account of the scheduled X");
  const from = {
    ...transfer,
    accountId: "savings",
    transferAccountId: "chequing",
    amount: 180_000,
    lines: [{ ...rentLine, amount: 180_000 }],
  };
  expect(scheduleWords({ ...transfer, amount: -180_000, lines: [rentLine], memo: "Fund" }, from)).toBe(
    "Changed the memo of the scheduled X",
  );
});
