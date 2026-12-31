/**
 * Opening Allot without saved data: on a first visit, or after a new version. Who someone is, their plan's code
 * and its figures load together, not each after the last (technical design §14).
 */
import type { QueryClient } from "@tanstack/react-query";
import { isMonth, monthOf, todayIn } from "../../domain/months";
import { activityQuery } from "./activity";
import { approvalsQuery } from "./approvals";
import { connectionsQuery } from "./connections";
import { homePlan, lastPlaces } from "./lastPlace";
import { accountsQuery, monthQuery } from "./plan";
import { meQuery } from "./queries";
import { categoriesQuery, registerQuery } from "./register";
import { approvalsShown, filterQuery, registerFiltersSchema } from "./registerFilters";
import { lookupsQuery } from "./reports";
import { scheduledQuery } from "./scheduled";
import { pageSearch, settlementQuery, settlementsQuery, settleQuery } from "./settle";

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
  } else {
    // Whether the plan has any decides if its accounts open, or the month, where Getting started is.
    void queryClient.prefetchQuery(categoriesQuery(planId));
    if (accounts?.accountId || accounts?.view === "all") {
      loadAbove(queryClient, planId, accounts.accountId);
      void queryClient.prefetchQuery(scheduledQuery(planId));
      void queryClient.prefetchInfiniteQuery(registerQuery(planId, accounts.accountId));
    }
  }
}

/**
 * Asks for what's above a register's rows however it's filtered: what waits to be approved, and one account's bank.
 * They're asked for along with the register, or they'd come after it and push its rows down.
 */
function loadAbove(queryClient: QueryClient, planId: string, accountId: string | undefined) {
  void queryClient.prefetchInfiniteQuery(approvalsQuery(planId, accountId));
  if (accountId) void queryClient.prefetchQuery(connectionsQuery(planId));
}

/**
 * Asks for the figures of the plan's screen at this address, which otherwise wait for `/api/me`: it has the currency
 * and time zone they're shown in. As on the home page, only `/api/me` decides what's shown. The router loads the
 * screen's code itself. Each has to be the query the screen itself makes, or it's read twice.
 */
export function loadPlace(queryClient: QueryClient, wide: boolean, pathname: string, search: Record<string, unknown>) {
  if (queryClient.getQueryData(meQuery.queryKey)) return;
  const [, plans, planId, section, detail] = pathname.split("/");
  if (plans !== "plans" || !planId) return;
  void queryClient.prefetchQuery(meQuery);
  void queryClient.prefetchQuery(accountsQuery(planId));

  // Another plan opened here is in the same household, so it has the same time zone.
  const timeZone = homePlan()?.timeZone;
  const today = timeZone && todayIn(timeZone, Date.now());
  const month = section || (today && monthOf(today));
  if (month && isMonth(month)) {
    void queryClient.prefetchQuery(monthQuery(planId, month));
  } else if (section === "accounts") {
    // On a phone, the accounts' own address is only their list.
    if (!wide && !detail && search["view"] !== "all") return;
    loadAbove(queryClient, planId, detail || undefined);
    // Without them, the rows would have no categories at first.
    void queryClient.prefetchQuery(categoriesQuery(planId));
    const filters = registerFiltersSchema.parse(search);
    // Its dates depend on today's, which isn't known on a first visit.
    if (filters.range && !today) return;
    const query = filterQuery(filters, today ?? "", detail);
    if (approvalsShown(query) === "needs-category")
      void queryClient.prefetchInfiniteQuery(approvalsQuery(planId, detail || undefined, true));
    // A filtered register doesn't show what's upcoming.
    if (!query) void queryClient.prefetchQuery(scheduledQuery(planId));
    void queryClient.prefetchInfiniteQuery(registerQuery(planId, detail || undefined, query));
  } else if (section === "reports") {
    void queryClient.prefetchQuery(lookupsQuery(planId));
  } else if (section === "settle") {
    void queryClient.prefetchQuery(settleQuery(planId));
    if (detail === "all")
      void queryClient.prefetchQuery(settlementsQuery(planId, pageSearch(search["page"]).page ?? 1));
    else if (detail) void queryClient.prefetchQuery(settlementQuery(planId, detail));
  } else if (section === "activity") {
    void queryClient.prefetchInfiniteQuery(activityQuery(planId));
  }
}
