import { createFileRoute } from "@tanstack/react-router";
import { RulesScreen } from "../rules/RulesScreen";

export const Route = createFileRoute("/plans/$planId/rules")({
  component: function Rules() {
    const { planId } = Route.useParams();
    return <RulesScreen planId={planId} />;
  },
});
