import { describe, expect, it } from "vitest";
import { mapYnabPlan } from "./map";
import { packFigures, unpackFigures } from "./packFigures";
import { ynabTestPlan } from "./testPlan";

describe("packFigures", () => {
  const result = mapYnabPlan(ynabTestPlan(), { planId: "01JDEVPLANTEST000000000000", currency: "CAD" });
  if (!result.ok) throw new Error("The test plan maps.");
  const figures = result.plan.ynab;

  it("gives back exactly what it was given", () => {
    expect(unpackFigures(packFigures(figures))).toEqual(figures);
  });

  it("refuses an unknown version or a position that isn't there", () => {
    expect(() => unpackFigures(JSON.stringify({ v: 2 }))).toThrow(/version 2/);
    const broken = JSON.parse(packFigures(figures)) as { categoryMonths: number[][] };
    broken.categoryMonths[0]![1] = 99;
    expect(() => unpackFigures(JSON.stringify(broken))).toThrow(/position 99/);
  });
});
