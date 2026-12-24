import { describe, expect, it } from "vitest";
import { mainCauses, median, purchasesText, type SpentRow, whatChanged } from "./whatChanged";

const months = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
const MONTH = "2026-12";

/** A category's months, the last being the one shown. Zeros have no row, as in the database. */
const spent = (categoryId: string, amounts: number[], purchases = 1): SpentRow[] =>
  [...months, MONTH].flatMap((month, i) => (amounts[i] ? [{ month, categoryId, amount: amounts[i], purchases, settled: 0 }] : []));

describe("median", () => {
  it("is the middle one, or halfway between the middle two", () => {
    expect(median([5, 1, 100])).toBe(5);
    expect(median([1, 2, 3, 100])).toBe(3); // 2.5, to a whole cent
    expect(median([])).toBe(0);
  });
});

describe("whatChanged", () => {
  it("compares with the median, which one odd month doesn't move", () => {
    const { standOut, total } = whatChanged(spent("dining", [200, 200, 2_000, 200, 200, 200, 350]), months, MONTH);
    expect(standOut).toMatchObject([{ now: 350, usual: 200, change: 150, history: [200, 200, 2_000, 200, 200, 200, 350] }]);
    expect(total).toBe(150);
  });

  it("puts the largest change first, whichever way it goes, and folds the smaller ones", () => {
    const steady = (n: number, last: number) => [n, n, n, n, n, n, last];
    const { standOut, smaller, total } = whatChanged(
      [...spent("rent", steady(100_000, 100_500)), ...spent("fun", steady(5_000, 9_000)), ...spent("clothes", steady(8_000, 0)), ...spent("coffee", steady(500, 700)), ...spent("phone", steady(4_000, 4_000))],
      months,
      MONTH,
    );
    expect(standOut.map((c) => [c.categoryId, c.change])).toEqual([["clothes", -8_000], ["fun", 4_000]]);
    // Rent moved by half a percent and coffee by two dollars. The phone bill didn't change, so it's nowhere.
    expect(smaller.map((c) => c.categoryId)).toEqual(["rent", "coffee"]);
    expect(total).toBe(-8_000 + 4_000 + 500 + 200);
  });

  it("keeps what isn't spent on in most months apart, out of the total", () => {
    const { irregular, standOut, total } = whatChanged([...spent("insurance", [0, 0, 0, 0, 0, 0, 124_000]), ...spent("gifts", [0, 0, 3_000, 0, 0, 0, 0])], months, MONTH);
    expect(irregular.map((c) => c.categoryId)).toEqual(["insurance"]);
    expect(standOut).toEqual([]);
    expect(total).toBe(0);
  });

  it("adds up what settling up did", () => {
    const rows: SpentRow[] = [...spent("rent", [100, 100, 100, 100, 100, 100, 0]), { month: MONTH, categoryId: "rent", amount: -50, purchases: 0, settled: -50 }];
    expect(whatChanged(rows, months, MONTH)).toMatchObject({ settled: -50, standOut: [{ change: -150, settled: -50 }] });
  });
});

describe("mainCauses", () => {
  const change = (categoryId: string, amount: number) => ({ categoryId, change: amount }) as Parameters<typeof mainCauses>[0]["standOut"][number];
  const names = (total: number, ...changes: [string, number][]) => mainCauses({ total, standOut: changes.map(([id, n]) => change(id, n)) }).map((c) => c.categoryId);
  it("names one when it's more than half, else two, and only those going the total's way", () => {
    expect(names(100, ["a", 90], ["b", 20])).toEqual(["a"]);
    expect(names(70, ["a", 50], ["b", 40], ["c", 30])).toEqual(["a", "b"]);
    expect(names(10, ["down", -50], ["up", 40], ["up2", 20])).toEqual(["up"]);
    expect(names(0)).toEqual([]);
  });
});

it("says how the purchases compare", () => {
  expect(purchasesText({ purchases: 7, usualPurchases: 4 })).toBe("7 purchases, usually 4.");
  expect(purchasesText({ purchases: 4, usualPurchases: 4 })).toBe("4 purchases, as usual.");
  expect(purchasesText({ purchases: 0, usualPurchases: 1 })).toBe("No purchases, usually 1.");
});
