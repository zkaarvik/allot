import { describe, expect, it } from "vitest";
import { settingsItemAt } from "./sections";

const at = (path: string) => settingsItemAt(`/plans/p1${path}`);

// The plan's layout shows the backup banner only where this is undefined.
describe("what's open in Settings at an address", () => {
  it("is the page, or null at the list and at a page that never was", () => {
    expect(at("/settings/backups")).toBe("backups");
    expect(at("/settings")).toBeNull();
    expect(at("/settings/nothing-here")).toBeNull();
  });

  it("is a screen from its menu, whatever is open in it", () => {
    for (const screen of ["connections", "rules", "import"]) expect(at(`/${screen}`)).toBe(screen);
    expect(at("/import/report")).toBe("import");
  });

  it("is undefined on every other screen", () => {
    for (const path of ["", "/2026-12", "/accounts", "/accounts/a1", "/activity", "/reports", "/settle"])
      expect(at(path)).toBeUndefined();
  });
});
