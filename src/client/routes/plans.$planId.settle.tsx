import { createFileRoute } from "@tanstack/react-router";
import { SettleScreen } from "../settle/SettleScreen";

export const Route = createFileRoute("/plans/$planId/settle")({
  /** Which open tab is shown; without it, or once that tab is settled, the default one. */
  validateSearch: (raw: Record<string, unknown>): { tab?: string } =>
    typeof raw["tab"] === "string" ? { tab: raw["tab"] } : {},
  component: function Settle() {
    const { planId } = Route.useParams();
    const { tab } = Route.useSearch();
    const navigate = Route.useNavigate();
    return <SettleScreen planId={planId} tabId={tab} onOpenTab={(id) => void navigate({ search: { tab: id } })} />;
  },
});
