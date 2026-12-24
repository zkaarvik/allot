import { createFileRoute } from "@tanstack/react-router";
import { ImportScreen } from "../import/ImportScreen";

export const Route = createFileRoute("/plans/$planId/import/")({
  component: function Import() {
    const { planId } = Route.useParams();
    return <ImportScreen key={planId} planId={planId} />;
  },
});
