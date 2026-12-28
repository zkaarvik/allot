/**
 * Opening the home page without saved data: on a first visit, or after a new version. Who someone is, their
 * plan's code and its figures load together, not each after the last (technical design §14).
 */
import type { QueryClient } from "@tanstack/react-query";
import { isMonth, monthOf, todayIn } from "../../domain/months";
import { homePlan, lastPlaces } from "./lastPlace";
import { accountsQuery, monthQuery } from "./plan";
import { meQuery } from "./queries";
import { registerQuery } from "./register";

/**
 * Asks for all the home page is about to need. Only `/api/me` decides what opens: the plan remembered here may be
 * gone, or not be the one that opens any more, and then its answer, even a refusal, is never shown.
 */
export function loadHome(queryClient: QueryClient, wide: boolean, loadCode: () => Promise<unknown>) {
  // With saved data, the plan opens at once and asks for everything itself.
  if (queryClient.getQueryData(meQuery.queryKey)) return;
  void queryClient.prefetchQuery(meQuery);
  // If this fails, opening the screen tries again, and says so if that fails too.
  loadCode().catch(() => undefined);

  const home = homePlan();
  if (!home) return;
  const { planId, timeZone } = home;
  void queryClient.prefetchQuery(accountsQuery(planId));
  const { month, accounts } = lastPlaces(planId);
  if (wide) {
    const open = month && isMonth(month) ? month : monthOf(todayIn(timeZone, Date.now()));
    void queryClient.prefetchQuery(monthQuery(planId, open));
  } else if (accounts?.accountId || accounts?.view === "all") {
    void queryClient.prefetchInfiniteQuery(registerQuery(planId, accounts.accountId));
  }
}
