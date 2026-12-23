/** The sections of Settings (/plans/$planId/settings/<section>), beside its menu (`SettingsFrame`). */
import { usePageTitle } from "../lib/pageTitle";
import { BackupSettings } from "./BackupSettings";
import { DeviceSettings } from "./DeviceSettings";
import { HouseholdSettings } from "./HouseholdSettings";
import { PlanSettings } from "./PlanSettings";
import { SECTION_TITLES, type SectionId } from "./sections";
import { SharedExpenses } from "./SharedExpenses";

/** `section` is null at Settings' own address, which has the first section beside the menu. */
export function SettingsScreen({ planId, section }: { planId: string; section: SectionId | null }) {
  usePageTitle(section ? `Settings: ${SECTION_TITLES[section]}` : "Settings");
  return (
    // Keyed by plan, so what's typed for one plan never shows in another.
    <OpenSection key={planId} planId={planId} id={section ?? "plan"} />
  );
}

function OpenSection({ planId, id }: { planId: string; id: SectionId }) {
  switch (id) {
    case "plan":
      return <PlanSettings planId={planId} />;
    case "shared-expenses":
      return <SharedExpenses planId={planId} />;
    case "household":
      return <HouseholdSettings planId={planId} />;
    case "backups":
      return <BackupSettings />;
    case "device":
      return <DeviceSettings />;
  }
}
