import { describe, expect, it } from "vitest";
import {
  changeText,
  comparedMonths,
  mainCauses,
  median,
  purchasesText,
  savedText,
  type SpentRow,
  whatChanged,
} from "./whatChanged";

const months = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
const MONTH = "2026-12";
const six = { compared: months, shown: months };

/** A category's months, the last being the one shown. Zeros have no row, as in the database. */
const spent = (categoryId: string, amounts: number[], purchases = 1): SpentRow[] =>
  [...months, MONTH].flatMap((month, i) =>
    amounts[i] ? [{ month, categoryId, amount: amounts[i], purchases, settled: 0, saved: 0 }] : [],
  );

describe("median", () => {
  it("is the middle one, or halfway between the middle two", () => {
    expect(median([5, 1, 100])).toBe(5);
    expect(median([1, 2, 3, 100])).toBe(3); // 2.5, to a whole cent
    expect(median([])).toBe(0);
  });
});

describe("whatChanged", () => {
  it("compares with the median, which one odd month doesn't move", () => {
    const { standOut, total } = whatChanged(spent("dining", [200, 200, 2_000, 200, 200, 200, 350]), six, MONTH);
    expect(standOut).toMatchObject([
      { now: 350, usual: 200, change: 150, history: [200, 200, 2_000, 200, 200, 200, 350] },
    ]);
    expect(total).toBe(150);
  });

  it("puts the largest change first, whichever way it goes, and folds the smaller ones", () => {
    const steady = (n: number, last: number) => [n, n, n, n, n, n, last];
    const { standOut, smaller, total } = whatChanged(
      [
        ...spent("rent", steady(100_000, 100_500)),
        ...spent("fun", steady(5_000, 9_000)),
        ...spent("clothes", steady(8_000, 0)),
        ...spent("coffee", steady(500, 700)),
        ...spent("phone", steady(4_000, 4_000)),
      ],
      six,
      MONTH,
    );
    expect(standOut.map((c) => [c.categoryId, c.change])).toEqual([
      ["clothes", -8_000],
      ["fun", 4_000],
    ]);
    // Rent moved by half a percent and coffee by two dollars. The phone bill didn't change, so it's nowhere.
    expect(smaller.map((c) => c.categoryId)).toEqual(["rent", "coffee"]);
    expect(total).toBe(-8_000 + 4_000 + 500 + 200);
  });

  it("keeps what isn't spent on in most months apart, out of the total", () => {
    const { irregular, standOut, total } = whatChanged(
      [...spent("insurance", [0, 0, 0, 0, 0, 0, 124_000]), ...spent("gifts", [0, 0, 3_000, 0, 0, 0, 0])],
      six,
      MONTH,
    );
    expect(irregular.map((c) => c.categoryId)).toEqual(["insurance"]);
    expect(standOut).toEqual([]);
    expect(total).toBe(0);
  });

  it("adds up what settling up did", () => {
    const rows: SpentRow[] = [
      ...spent("rent", [100, 100, 100, 100, 100, 100, 0]),
      { month: MONTH, categoryId: "rent", amount: -50, purchases: 0, settled: -50, saved: 0 },
    ];
    expect(whatChanged(rows, six, MONTH)).toMatchObject({ settled: -50, standOut: [{ change: -150, settled: -50 }] });
  });
});

describe("against the same month last year", () => {
  it("counts everything, also what wasn't spent on then, and keeps the year's history", () => {
    const rows: SpentRow[] = [
      { month: "2025-12", categoryId: "gifts", amount: 300, purchases: 3, settled: 0, saved: 0 },
      { month: "2026-11", categoryId: "gifts", amount: 50, purchases: 1, settled: 0, saved: 0 },
      { month: MONTH, categoryId: "gifts", amount: 200, purchases: 2, settled: 0, saved: 0 },
      { month: MONTH, categoryId: "insurance", amount: 900, purchases: 1, settled: 0, saved: 0 },
    ];
    const { standOut, irregular, total } = whatChanged(rows, comparedMonths("last-year", MONTH, "2020-01-01"), MONTH);
    expect(standOut).toMatchObject([
      { categoryId: "insurance", usual: 0, change: 900 },
      {
        categoryId: "gifts",
        usual: 300,
        change: -100,
        usualPurchases: 3,
        history: [300, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 50, 200],
      },
    ]);
    expect(irregular).toEqual([]);
    expect(total).toBe(800);
  });
});

describe("comparedMonths", () => {
  it("reaches back 6 or 12 months, or to the same month last year", () => {
    expect(comparedMonths("6-months", MONTH, "2020-01-01")).toEqual(six);
    expect(comparedMonths("12-months", MONTH, "2020-01-01").compared).toHaveLength(12);
    expect(comparedMonths("last-year", MONTH, "2020-01-01")).toMatchObject({
      compared: ["2025-12"],
      shown: { length: 12 },
    });
  });
  it("leaves out what's before the plan's first full month, and says when that's too few", () => {
    expect(comparedMonths("12-months", MONTH, "2026-08-15").compared).toEqual(["2026-09", "2026-10", "2026-11"]);
    expect(comparedMonths("6-months", MONTH, "2026-09-02").compared).toEqual([]);
    expect(comparedMonths("last-year", MONTH, "2025-12-02").compared).toEqual([]);
    expect(comparedMonths("last-year", MONTH, "2025-12-01").compared).toEqual(["2025-12"]);
  });
});

describe("mainCauses", () => {
  const change = (categoryId: string, amount: number) =>
    ({ categoryId, change: amount }) as Parameters<typeof mainCauses>[0]["standOut"][number];
  const names = (total: number, ...changes: [string, number][]) =>
    mainCauses({ total, standOut: changes.map(([id, n]) => change(id, n)) }).map((c) => c.categoryId);
  it("names one when it's more than half, else two, and only those going the total's way", () => {
    expect(names(100, ["a", 90], ["b", 20])).toEqual(["a"]);
    expect(names(70, ["a", 50], ["b", 40], ["c", 30])).toEqual(["a", "b"]);
    expect(names(10, ["down", -50], ["up", 40], ["up2", 20])).toEqual(["up"]);
    expect(names(0)).toEqual([]);
  });
});

it("says how the purchases compare", () => {
  expect(purchasesText({ purchases: 7, usualPurchases: 4 }, "6-months")).toBe("7 purchases, usually 4.");
  expect(purchasesText({ purchases: 4, usualPurchases: 4 }, "6-months")).toBe("4 purchases, as usual.");
  expect(purchasesText({ purchases: 0, usualPurchases: 1 }, "12-months")).toBe("No purchases, usually 1.");
  expect(purchasesText({ purchases: 7, usualPurchases: 4 }, "last-year")).toBe("7 purchases, 4 last year.");
  expect(purchasesText({ purchases: 4, usualPurchases: 4 }, "last-year")).toBe("4 purchases, the same as last year.");
});

describe("savings", () => {
  const rows: SpentRow[] = [
    { month: "2025-12", categoryId: "fund", amount: 0, purchases: 0, settled: 0, saved: -5_000 },
    { month: MONTH, categoryId: "dining", amount: 10, purchases: 1, settled: 0, saved: 0 },
  ];
  const dollars = (n: number) => `$${n}`;
  it("are apart from spending, and not in its total", () => {
    const { standOut, total, saved } = whatChanged(rows, comparedMonths("last-year", MONTH, "2020-01-01"), MONTH);
    expect(standOut.map((c) => c.categoryId)).toEqual(["dining"]);
    expect(total).toBe(10);
    expect(saved).toMatchObject([{ categoryId: "fund", now: 0, usual: -5_000, change: 5_000 }]);
    expect(saved[0]!.history[0]).toBe(-5_000);
  });
  it("say which way the money went", () => {
    expect(savedText({ now: 0, usual: -5_000 }, "last-year", dollars)).toBe("Nothing saved, $5000 withdrawn last year");
    expect(savedText({ now: 500, usual: 400 }, "6-months", dollars)).toBe("$500 saved, usually $400 saved");
    expect(savedText({ now: -50, usual: 0 }, "12-months", dollars)).toBe("$50 withdrawn, usually nothing");
  });
  it("say when money came in to a category", () => {
    expect(changeText({ now: 0, usual: -90, purchases: 0, usualPurchases: 0 }, "last-year", dollars)).toBe(
      "Nothing spent. Last year, $90 came in.",
    );
    expect(changeText({ now: -20, usual: 30, purchases: 1, usualPurchases: 2 }, "6-months", dollars)).toBe(
      "1 purchase, usually 2. $20 more came in than was spent.",
    );
    expect(changeText({ now: 40, usual: 30, purchases: 2, usualPurchases: 2 }, "6-months", dollars)).toBe(
      "2 purchases, as usual.",
    );
  });
});
