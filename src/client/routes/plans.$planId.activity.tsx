import { createFileRoute } from "@tanstack/react-router";
import { ActivityScreen } from "../activity/ActivityScreen";

export const Route = createFileRoute("/plans/$planId/activity")({
  component: function Activity() {
    const { planId } = Route.useParams();
    return <ActivityScreen planId={planId} />;
  },
});
