import { describe, expect, it } from "vitest";
import { COUNT_MS, countedAt } from "./countedAt";

describe("countedAt", () => {
  it("starts at the old amount and ends exactly at the new one", () => {
    expect(countedAt(41200, 0, 0)).toBe(41200);
    expect(countedAt(41200, 0, COUNT_MS)).toBe(0);
    expect(countedAt(41200, 0, COUNT_MS * 10)).toBe(0);
  });

  it("only shows whole cents, and never goes past either amount", () => {
    for (let ms = 0; ms <= COUNT_MS; ms += 7) {
      const shown = countedAt(-3842, 1999, ms);
      expect(Number.isInteger(shown)).toBe(true);
      expect(shown).toBeGreaterThanOrEqual(-3842);
      expect(shown).toBeLessThanOrEqual(1999);
    }
  });
});
