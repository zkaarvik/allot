import { createFileRoute } from "@tanstack/react-router";
import { pageSearch } from "../lib/settle";
import { ReceiptScreen } from "../settle/ReceiptScreen";

/** A settlement's receipt. A page of its own rather than part of Settle up, so it isn't nested in that route. */
export const Route = createFileRoute("/plans/$planId/settle_/$settlementId")({
  /** The list it was opened from, which its link goes back to: a page of every settlement, or without it, Settle up. */
  validateSearch: (raw: Record<string, unknown>): { from?: "all"; page?: number } =>
    raw["from"] === "all" ? { from: "all", ...pageSearch(raw["page"]) } : {},
  component: function Receipt() {
    const { planId, settlementId } = Route.useParams();
    const { from, page } = Route.useSearch();
    return <ReceiptScreen planId={planId} settlementId={settlementId} from={from} page={page} />;
  },
});
