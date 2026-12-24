import { createFileRoute, redirect } from "@tanstack/react-router";
import { sectionRedirect } from "../settings/sections";

/** One page of Settings, which the settings route draws. */
export const Route = createFileRoute("/plans/$planId/settings/$section")({
  beforeLoad: ({ params: { planId, section } }) => {
    const elsewhere = sectionRedirect(planId, section);
    if (elsewhere) throw redirect({ ...elsewhere, replace: true });
  },
});
