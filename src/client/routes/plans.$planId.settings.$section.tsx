import { createFileRoute, redirect } from "@tanstack/react-router";
import { isSection, MOVED } from "../settings/sections";

/** One page of Settings, which the settings route draws. An older address goes to where its settings are now, and one that never was goes to the list. */
export const Route = createFileRoute("/plans/$planId/settings/$section")({
  beforeLoad: ({ params: { planId, section } }) => {
    if (isSection(section)) return;
    if (section === "import-limit") throw redirect({ to: "/plans/$planId/import", params: { planId }, replace: true });
    const moved = MOVED[section];
    if (moved)
      throw redirect({
        to: "/plans/$planId/settings/$section",
        params: { planId, section: moved.section },
        hash: moved.hash,
        replace: true,
      });
    throw redirect({ to: "/plans/$planId/settings", params: { planId }, replace: true });
  },
});
