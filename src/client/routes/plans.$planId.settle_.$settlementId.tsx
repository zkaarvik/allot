import { createFileRoute } from "@tanstack/react-router";
import { ReceiptScreen } from "../settle/ReceiptScreen";

/** A settlement's receipt. A page of its own rather than part of Settle up, so it isn't nested in that route. */
export const Route = createFileRoute("/plans/$planId/settle_/$settlementId")({
  component: function Receipt() {
    const { planId, settlementId } = Route.useParams();
    return <ReceiptScreen planId={planId} settlementId={settlementId} />;
  },
});
