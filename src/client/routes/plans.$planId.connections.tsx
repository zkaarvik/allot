import { createFileRoute } from "@tanstack/react-router";
import { ConnectionsScreen } from "../connections/ConnectionsScreen";

export const Route = createFileRoute("/plans/$planId/connections")({
  component: function Connections() {
    const { planId } = Route.useParams();
    return <ConnectionsScreen planId={planId} />;
  },
});
