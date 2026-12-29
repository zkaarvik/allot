import { createFileRoute } from "@tanstack/react-router";
import { pageSearch } from "../lib/settle";
import { SettlementsScreen } from "../settle/SettlementsScreen";

/** Every settlement, a page at a time. A screen of its own, like a receipt. */
export const Route = createFileRoute("/plans/$planId/settle_/all")({
  validateSearch: (raw: Record<string, unknown>) => pageSearch(raw["page"]),
  component: function Settlements() {
    const { planId } = Route.useParams();
    const { page } = Route.useSearch();
    return <SettlementsScreen planId={planId} page={page} />;
  },
});
