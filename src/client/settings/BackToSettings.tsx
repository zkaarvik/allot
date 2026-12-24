import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "../ui/icons";

/** Goes back to the menu of Settings, from a section or a screen the menu opens, where there isn't room beside it. */
export function BackToSettings({ planId }: { planId: string }) {
  return (
    <Link
      to="/plans/$planId/settings"
      params={{ planId }}
      className="mb-1 inline-flex min-h-11 items-center gap-1 rounded-tab font-semibold outline-none focus-visible:outline-2 focus-visible:outline-focus"
    >
      <ArrowLeft className="size-4" />
      Settings
    </Link>
  );
}
