import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import type { ReportSearch } from "../lib/reports";
import { ReportsScreen } from "../reports/ReportsScreen";

const ids = z.array(z.string()).optional().catch(undefined);
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .catch(undefined);

// The filters live in the address, so a report can be shared as a link. Anything unexpected falls back.
const searchSchema = z.object({
  report: z.enum(["spending", "changes", "trend", "cashflow", "net-worth", "income"]).catch("spending"),
  range: z
    .enum(["this-month", "last-month", "3-months", "12-months", "this-year", "last-year", "all", "custom"])
    .catch("12-months"),
  from: day,
  to: day,
  accounts: ids,
  categories: ids,
  mine: z.boolean().optional().catch(undefined),
  by: z.enum(["category", "group"]).optional().catch(undefined),
  usual: z.enum(["12-months", "last-year"]).optional().catch(undefined),
});

export const Route = createFileRoute("/plans/$planId/reports")({
  validateSearch: (raw: Record<string, unknown>): ReportSearch => searchSchema.parse(raw),
  component: function Reports() {
    const { planId } = Route.useParams();
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <ReportsScreen
        planId={planId}
        search={search}
        setSearch={(change) =>
          void navigate({ search: (prev: ReportSearch) => ({ ...prev, ...change }), replace: true })
        }
      />
    );
  },
});
