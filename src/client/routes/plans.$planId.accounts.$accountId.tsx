import { createFileRoute } from "@tanstack/react-router";
import { Register } from "../accounts/Register";
import { type RegisterFilters, registerFiltersSchema } from "../lib/registerFilters";

export const Route = createFileRoute("/plans/$planId/accounts/$accountId")({
  validateSearch: (raw: Record<string, unknown>): RegisterFilters => registerFiltersSchema.parse(raw),
  component: function Account() {
    const { planId, accountId } = Route.useParams();
    const filters = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <Register
        // Keyed by account, so the list's scroll position and pages start fresh in each account.
        key={accountId}
        planId={planId}
        accountId={accountId}
        filters={filters}
        setFilters={(change) =>
          void navigate({ search: (prev: RegisterFilters) => ({ ...prev, ...change }), replace: true })
        }
      />
    );
  },
});
