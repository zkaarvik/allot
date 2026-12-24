import { describe, expect, it } from "vitest";
import { SECTIONS, sectionRedirect, settingsItemAt } from "./sections";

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

describe("where an address in Settings goes", () => {
  it("is nowhere else for a page there is", () => {
    for (const section of SECTIONS) expect(sectionRedirect("p1", section)).toBeNull();
  });

  it("is where the settings are now for what used to be a page of its own", () => {
    const page = "/plans/$planId/settings/$section";
    expect(sectionRedirect("p1", "shared-categories")).toEqual({
      to: page,
      params: { planId: "p1", section: "shared-expenses" },
      hash: "shared-categories",
    });
    expect(sectionRedirect("p1", "region")).toEqual({
      to: page,
      params: { planId: "p1", section: "household" },
      hash: "region",
    });
    expect(sectionRedirect("p1", "plans")).toEqual({ to: page, params: { planId: "p1", section: "household" } });
    expect(sectionRedirect("p1", "import-limit")).toEqual({
      to: page,
      params: { planId: "p1", section: "household" },
      hash: "import-limit",
    });
  });

  it("is the list for a page that never was", () => {
    for (const section of ["nothing-here", "constructor"])
      expect(sectionRedirect("p1", section)).toEqual({ to: "/plans/$planId/settings", params: { planId: "p1" } });
  });
});
