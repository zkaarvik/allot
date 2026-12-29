import { createFileRoute } from "@tanstack/react-router";
import { SettlementsScreen } from "../settle/SettlementsScreen";

/** Every settlement. A page of its own, like a receipt. */
export const Route = createFileRoute("/plans/$planId/settle_/all")({
  component: function Settlements() {
    const { planId } = Route.useParams();
    return <SettlementsScreen planId={planId} />;
  },
});
