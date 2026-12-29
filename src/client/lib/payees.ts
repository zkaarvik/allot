/** Payees to choose from while typing one, and the category each was last given (product plan §5.3). */
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { call } from "./api";
import { planApi } from "./plan";

export interface PayeeOption {
  id: string;
  name: string;
}

export const payeesQuery = (planId: string) =>
  queryOptions({
    queryKey: ["plan", planId, "payees"] as const,
    queryFn: () => call(planApi.payees.$get({ param: { planId } })),
  });

/**
 * For a button that opens a payee field: loads the payees as the pointer or the focus reaches it, so they're there
 * sooner. The field reads them itself when it opens. Ones already loaded or saved do until then.
 */
export function usePayeesAhead(planId: string) {
  const queryClient = useQueryClient();
  const load = () => {
    const query = payeesQuery(planId);
    if (!queryClient.getQueryData(query.queryKey)) void queryClient.prefetchQuery(query);
  };
  return { onHoverStart: load, onFocus: load, onPressStart: load };
}

/** Under the plan's key, so a write that could change the answer has it read again. */
export const payeeCategoryQuery = (planId: string, payeeId: string) =>
  queryOptions({
    queryKey: ["plan", planId, "payee-category", payeeId] as const,
    queryFn: () => call(planApi.payees[":payeeId"].category.$get({ param: { planId, payeeId } })),
  });

const folded = (text: string) => text.trim().toLocaleLowerCase("en-CA");

/** Payees for what's typed so far: names starting with it, then names with a word starting with it, then the rest that hold it. */
export function matchPayees(payees: readonly PayeeOption[], typed: string, limit = 8): PayeeOption[] {
  const text = folded(typed);
  if (text === "") return [];
  const rank = (p: PayeeOption) => {
    const name = folded(p.name);
    return name.startsWith(text) ? 0 : name.includes(` ${text}`) ? 1 : name.includes(text) ? 2 : 3;
  };
  return payees
    .map((payee) => ({ payee, rank: rank(payee) }))
    .filter((m) => m.rank < 3)
    .sort((a, b) => a.rank - b.rank || a.payee.name.localeCompare(b.payee.name, "en-CA"))
    .slice(0, limit)
    .map((m) => m.payee);
}

/** The payee with exactly this name, whatever its capitals. */
export const payeeNamed = (payees: readonly PayeeOption[], typed: string) =>
  payees.find((p) => folded(p.name) === folded(typed));
