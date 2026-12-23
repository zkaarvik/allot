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
export const MOVED: Partial<Record<string, { section: SectionId; hash?: string }>> = {
  "shared-categories": { section: "shared-expenses", hash: "shared-categories" },
  region: { section: "household", hash: "region" },
  plans: { section: "household" },
};

/** What's open in Settings at an address: null at its own, undefined outside it. */
export function settingsItemAt(pathname: string): SettingsItem | null | undefined {
  const [, , , screen, detail] = pathname.split("/");
  if (screen === "settings") return isSection(detail) ? detail : null;
  return SCREENS.find((s) => s === screen);
}
