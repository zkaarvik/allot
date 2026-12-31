import { describe, expect, it } from "vitest";
import { monthRange } from "../../domain/months";
import { amountTicks, monthTicks, stackToTotal } from "./chartTicks";

const dollars = (low: number, high: number) => amountTicks(low * 100, high * 100, 100).map((t) => t / 100);

describe("the amounts beside a chart", () => {
  it("are round, and reach past the highest and lowest", () => {
    expect(dollars(0, 3000)).toEqual([0, 1000, 2000, 3000]);
    expect(dollars(0, 1320)).toEqual([0, 500, 1000, 1500]);
    expect(dollars(0, 870)).toEqual([0, 250, 500, 750, 1000]);
    expect(dollars(-74_808, 218_096)).toEqual([-100_000, 0, 100_000, 200_000, 300_000]);
    expect(dollars(-900, 0)).toEqual([-1000, -750, -500, -250, 0]);
  });

  it("are zero once when there's nothing", () => {
    expect(dollars(0, 0)).toEqual([0]);
  });

  it("are never less than a dollar or a yen apart", () => {
    expect(dollars(0, 0.4)).toEqual([0, 1]);
    expect(dollars(0, 9)).toEqual([0, 5, 10]);
    expect(amountTicks(0, 3, 1)).toEqual([0, 1, 2, 3]);
  });
});

describe("a month's stack", () => {
  it("is every value as it is, without refunds", () => {
    expect(stackToTotal([300, 0, 200])).toEqual([300, 0, 200]);
    expect(stackToTotal([])).toEqual([]);
  });

  it("ends at the total when a category has more refunds than spending", () => {
    expect(stackToTotal([400, 300, -50])).toEqual([400, 250, 0]);
    expect(stackToTotal([-50, 400, 300])).toEqual([0, 400, 250]);
    // More than the top one has, so the next one down gives the rest.
    expect(stackToTotal([400, 30, -50])).toEqual([380, 0, 0]);
  });

  it("goes below zero when there's more refunded than spent", () => {
    expect(stackToTotal([20, -100, -50])).toEqual([0, -100, -30]);
    expect(stackToTotal([50, -50])).toEqual([0, 0]);
  });
});

describe("the months under a chart", () => {
  const sixYears = monthRange("2021-01", "2026-12");

  it("are each January when years of them are close together", () => {
    const januaries = ["2021-01", "2022-01", "2023-01", "2024-01", "2025-01", "2026-01"];
    expect(monthTicks(sixYears, 320, 52)).toEqual(januaries);
    expect(monthTicks(monthRange("2020-11", "2026-03"), 320, 52)).toEqual(januaries);
  });

  it("are the same months each year when more fit", () => {
    expect(monthTicks(sixYears, 660, 52).slice(0, 4)).toEqual(["2021-01", "2021-07", "2022-01", "2022-07"]);
  });

  it("are all there when they fit", () => {
    const year = monthRange("2026-02", "2027-01");
    expect(monthTicks(year, 600, 50)).toEqual(year);
  });
});
