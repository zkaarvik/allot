import { linkOptions } from "@tanstack/react-router";

/** The pages of Settings. Each has its own address, /plans/$planId/settings/<id>. */
export const SECTIONS = ["plan", "shared-expenses", "household", "backups", "device"] as const;
export type SectionId = (typeof SECTIONS)[number];

/** The plan's other screens in the menu, which keep addresses of their own: /plans/$planId/<id>. */
export const SCREENS = ["connections", "rules", "import"] as const;
export type SettingsItem = SectionId | (typeof SCREENS)[number];

export const SECTION_TITLES: Record<SectionId, string> = {
  plan: "Name and currency",
  "shared-expenses": "Shared expenses",
  household: "Household",
  backups: "Backups",
  device: "Data on this device",
};

export const isSection = (id: string | undefined): id is SectionId => SECTIONS.some((s) => s === id);

/** Where what used to be a page of its own is now. */
const MOVED: Partial<Record<string, { section: SectionId; hash?: string }>> = {
  "shared-categories": { section: "shared-expenses", hash: "shared-categories" },
  region: { section: "household", hash: "region" },
  plans: { section: "household" },
};

/**
 * Where an address in Settings goes instead: an older one to where its settings are now, and one that never was to
 * the list. Null for a page there is.
 */
export function sectionRedirect(planId: string, section: string) {
  if (isSection(section)) return null;
  if (section === "import-limit") return linkOptions({ to: "/plans/$planId/import", params: { planId } });
  const moved = Object.hasOwn(MOVED, section) ? MOVED[section] : undefined;
  if (!moved) return linkOptions({ to: "/plans/$planId/settings", params: { planId } });
  return linkOptions({
    to: "/plans/$planId/settings/$section",
    params: { planId, section: moved.section },
    hash: moved.hash,
  });
}

/** What's open in Settings at an address: null at its own, undefined outside it. */
export function settingsItemAt(pathname: string): SettingsItem | null | undefined {
  const [, , , screen, detail] = pathname.split("/");
  if (screen === "settings") return isSection(detail) ? detail : null;
  return SCREENS.find((s) => s === screen);
}
