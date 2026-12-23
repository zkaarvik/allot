import { describe, expect, it } from "vitest";
import { lastDollarAssigned } from "./coinDrop";

const before = { key: "plan/2026-12", waiting: 500_00, assigned: 1000_00 };

describe("lastDollarAssigned", () => {
  it("is true when assigning brings Waiting for a job to $0.00", () => {
    expect(lastDollarAssigned(before, { ...before, waiting: 0, assigned: 1500_00 })).toBe(true);
  });

  it("is false while money is still waiting, or when more was assigned than the plan has", () => {
    expect(lastDollarAssigned(before, { ...before, waiting: 1, assigned: 1499_99 })).toBe(false);
    expect(lastDollarAssigned(before, { ...before, waiting: -1, assigned: 1500_01 })).toBe(false);
  });

  it("is false when the money went down instead", () => {
    expect(lastDollarAssigned(before, { ...before, waiting: 0 })).toBe(false);
  });

  it("is false when taking money back reaches $0.00", () => {
    expect(lastDollarAssigned({ ...before, waiting: -50_00 }, { ...before, waiting: 0, assigned: 950_00 })).toBe(false);
  });

  it("is false when another month or plan opens at $0.00", () => {
    expect(lastDollarAssigned(before, { key: "plan/2027-01", waiting: 0, assigned: 1500_00 })).toBe(false);
  });
});
