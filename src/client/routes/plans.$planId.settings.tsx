import { createFileRoute, useParams } from "@tanstack/react-router";
import { isSection } from "../settings/sections";
import { SettingsScreen } from "../settings/SettingsScreen";

/** The open section of Settings; the plan's route draws the menu beside it. The routes under this one only give sections their addresses. */
export const Route = createFileRoute("/plans/$planId/settings")({
  component: function Settings() {
    const { planId } = Route.useParams();
    const { section } = useParams({ strict: false });
    return <SettingsScreen planId={planId} section={isSection(section) ? section : null} />;
  },
});
