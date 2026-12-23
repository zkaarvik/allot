import { describe, expect, it } from "vitest";
import { cents } from "../../domain/money";
import { MIN_FILL, slotState } from "./slotState";

describe("slotState", () => {
  it("shows an overspent category as a full, striped slot whatever it was funded", () => {
    expect(slotState(cents(-3842), 0.4)).toEqual({ kind: "overspent", fill: 1 });
  });

  it("shows $0.00 as an empty slot", () => {
    expect(slotState(cents(0), 1)).toEqual({ kind: "empty", fill: 0 });
  });

  it("fills a partly funded category to its share", () => {
    expect(slotState(cents(6380), 0.26)).toEqual({ kind: "partial", fill: 0.26 });
  });

  it("never lets money left look like an empty slot", () => {
    expect(slotState(cents(1), 0)).toEqual({ kind: "low", fill: MIN_FILL });
  });

  it("is low with less than a fifth left", () => {
    expect(slotState(cents(2162), 0.144)).toEqual({ kind: "low", fill: 0.144 });
    expect(slotState(cents(3000), 0.2)).toEqual({ kind: "partial", fill: 0.2 });
  });

  it("caps the fill at full", () => {
    expect(slotState(cents(54000), 3)).toEqual({ kind: "full", fill: 1 });
    expect(slotState(cents(54000), Number.NaN)).toEqual({ kind: "full", fill: 1 });
  });
});
