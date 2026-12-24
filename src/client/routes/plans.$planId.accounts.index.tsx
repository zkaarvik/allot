import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Register } from "../accounts/Register";
import { type RegisterFilters, registerFiltersSchema } from "../lib/registerFilters";

/** `view=all` opens All accounts on a phone, where this address otherwise shows the list of accounts. */
const searchSchema = registerFiltersSchema.extend({ view: z.enum(["all"]).optional().catch(undefined) });
type Search = RegisterFilters & { view?: "all" | undefined };

export const Route = createFileRoute("/plans/$planId/accounts/")({
  validateSearch: (raw: Record<string, unknown>): Search => searchSchema.parse(raw),
  component: function AllAccounts() {
    const { planId } = Route.useParams();
    const { view: _view, ...filters } = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <Register
        planId={planId}
        filters={filters}
        // With view=all, a filtered link opens on a phone too, and clearing the filters there stays here.
        setFilters={(change) =>
          void navigate({ search: (prev: Search) => ({ ...prev, ...change, view: "all" as const }), replace: true })
        }
      />
    );
  },
});
