/**
 * A register's search and filters (product plan §5.3). They're kept in the address, so a filtered
 * register can be shared as a link, and the back button returns to it.
 */
import { z } from "zod";
import { NEEDS_CATEGORY, SEARCH_MAX } from "../../domain/registerSearch";
import { type RangePreset, rangeDates } from "./reports";

const ids = z.array(z.string()).optional().catch(undefined);
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .catch(undefined);
const amount = z.number().int().min(0).optional().catch(undefined);

// Anything unexpected in the address is left out. A search such as 42 arrives as a number.
export const registerFiltersSchema = z.object({
  q: z
    .union([z.string(), z.number().transform(String)])
    .transform((q) => q.slice(0, SEARCH_MAX))
    .optional()
    .catch(undefined),
  categories: ids,
  accounts: ids,
  range: z
    .enum(["this-month", "last-month", "3-months", "12-months", "this-year", "last-year", "custom"])
    .optional()
    .catch(undefined),
  from: day,
  to: day,
  min: amount,
  max: amount,
  status: z.enum(["uncleared", "cleared", "reconciled", "pending"]).optional().catch(undefined),
  shared: z.enum(["to_share", "on_tab", "settled"]).optional().catch(undefined),
});

export interface RegisterFilters {
  /** What's typed in the search. */
  q?: string | undefined;
  /** Category ids, or `NEEDS_CATEGORY`; any when empty. */
  categories?: string[] | undefined;
  /** Account ids, in All accounts; any when empty. */
  accounts?: string[] | undefined;
  range?: Exclude<RangePreset, "all"> | undefined;
  /** Dates, for a custom range. */
  from?: string | undefined;
  to?: string | undefined;
  /** The smallest and largest amount in minor units, whatever the direction. */
  min?: number | undefined;
  max?: number | undefined;
  status?: "uncleared" | "cleared" | "reconciled" | "pending" | undefined;
  /** Only transactions with a line in this shared state (product plan §6.2). */
  shared?: "to_share" | "on_tab" | "settled" | undefined;
}

/** Every filter off, the search included. */
export const NO_FILTERS = {
  q: undefined,
  categories: undefined,
  accounts: undefined,
  range: undefined,
  from: undefined,
  to: undefined,
  min: undefined,
  max: undefined,
  status: undefined,
  shared: undefined,
} satisfies RegisterFilters;

export interface FilterQuery {
  search?: string;
  categories?: string;
  accounts?: string;
  from?: string;
  to?: string;
  min?: string;
  max?: string;
  status?: NonNullable<RegisterFilters["status"]>;
  shared?: NonNullable<RegisterFilters["shared"]>;
}

/** What the API is asked for, or null when nothing is filtered. `accountId` is the register's own account. */
export function filterQuery(filters: RegisterFilters, today: string, accountId?: string): FilterQuery | null {
  const query: FilterQuery = {};
  const search = filters.q?.trim();
  if (search) query.search = search;
  if (filters.categories?.length) query.categories = [...filters.categories].sort().join(",");
  if (filters.accounts?.length && !accountId) query.accounts = [...filters.accounts].sort().join(",");
  if (filters.range)
    Object.assign(query, rangeDates({ range: filters.range, from: filters.from, to: filters.to }, today, null));
  const [min, max] =
    filters.min !== undefined && filters.max !== undefined && filters.min > filters.max
      ? [filters.max, filters.min]
      : [filters.min, filters.max];
  if (min !== undefined) query.min = String(min);
  if (max !== undefined) query.max = String(max);
  if (filters.status) query.status = filters.status;
  if (filters.shared) query.shared = filters.shared;
  return Object.keys(query).length > 0 ? query : null;
}

/**
 * Which of the transactions to approve show above a register. Searches and filters cover only the list below them,
 * except "Needs a category" by itself: the plan's count of those, which opens it, includes what waits to be approved.
 */
export function approvalsShown(query: FilterQuery | null): "all" | "needs-category" | "none" {
  if (!query) return "all";
  return Object.keys(query).length === 1 && query.categories === NEEDS_CATEGORY ? "needs-category" : "none";
}

/** How many filters are on behind the Filters button: all but the search and Shared, which always show. */
export function panelFilterCount(filters: RegisterFilters, accountId?: string): number {
  return [
    filters.categories?.length,
    !accountId && filters.accounts?.length,
    filters.range,
    filters.min !== undefined || filters.max !== undefined,
    filters.status,
  ].filter(Boolean).length;
}
