/** What every plan shares: the plans themselves, the household's country and time zone, and the daily limit on imports. */
import { ImportLimitSetting } from "../import/ImportLimitSetting";
import { Section } from "./forms";
import { PlansSettings } from "./PlansSettings";
import { RegionSettings } from "./RegionSettings";

export function HouseholdSettings({ planId }: { planId: string }) {
  return (
    <Section id="household" about="Shared by every plan.">
      <PlansSettings planId={planId} />
      <RegionSettings />
      <ImportLimitSetting planId={planId} />
    </Section>
  );
}
