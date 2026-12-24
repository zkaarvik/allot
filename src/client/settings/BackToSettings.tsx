import { BackLink } from "../ui/BackLink";

/** Goes back to the menu of Settings, from a section or a screen the menu opens, where there isn't room beside it. */
export function BackToSettings({ planId }: { planId: string }) {
  return (
    <BackLink to="/plans/$planId/settings" planId={planId} className="mb-1">
      Settings
    </BackLink>
  );
}
