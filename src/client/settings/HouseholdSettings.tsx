/** What every plan shares: the plans themselves, and the household's country and time zone. */
import { Section } from "./forms";
import { PlansSettings } from "./PlansSettings";
import { RegionSettings } from "./RegionSettings";

export function HouseholdSettings({ planId }: { planId: string }) {
  return (
    <Section id="household" about="Shared by every plan.">
      <PlansSettings planId={planId} />
      <RegionSettings />
    </Section>
  );
}
