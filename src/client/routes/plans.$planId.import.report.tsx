import { createFileRoute } from "@tanstack/react-router";
import { ReportScreen } from "../import/ReportScreen";

export const Route = createFileRoute("/plans/$planId/import/report")({
  component: function ImportReport() {
    const { planId } = Route.useParams();
    return <ReportScreen planId={planId} />;
  },
});
