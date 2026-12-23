import { describe, expect, it } from "vitest";
import { dayLabel } from "./dates";

describe("dayLabel", () => {
  it("leaves out the year in the current year", () => {
    expect(dayLabel("2026-12-13", "2026-12-14")).toBe("Dec 13");
    expect(dayLabel("2026-05-01", "2026-12-14")).toBe("May 1");
  });

  it("adds the year outside the current year", () => {
    expect(dayLabel("2025-12-13", "2026-01-02")).toBe("Dec 13, 2025");
  });
});
