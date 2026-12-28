/**
 * Where each section of a plan was last open, remembered on this device: the month, the account and the
 * report. The navigation returns there; a section that's already open has its starting place instead.
 */
import type { QueryClient } from "@tanstack/react-query";
import { linkOptions } from "@tanstack/react-router";
import { isMonth } from "../../domain/months";
import { accountsQuery } from "./plan";
import type { ReportSearch } from "./reports";

export interface LastPlaces {
  /** Left out for the month that was current, so the plan doesn't open on an old one when the next begins. */
  month?: string | undefined;
  /** Neither for the accounts' own address: All accounts, or a phone's list. Searches and filters aren't kept. */
  accounts?: { accountId?: string | undefined; view?: "all" | undefined } | undefined;
  reports?: ReportSearch | undefined;
}

/** What an address in a plan changes in what's remembered; null for sections with nothing to return to. */
export function placeAt(pathname: string, search: object, thisMonth: string): LastPlaces | null {
  const [, , , section, detail] = pathname.split("/");
  if (!section) return null;
  if (isMonth(section)) return { month: section === thisMonth ? undefined : section };
  if (section === "accounts")
    return {
      accounts: detail ? { accountId: detail } : "view" in search && search.view === "all" ? { view: "all" } : {},
    };
  // The route checks a report's search each time it opens, so one saved by an older version is safe.
  if (section === "reports") return { reports: search as ReportSearch };
  return null;
}

const PREFIX = "allot-last-place:";
const key = (planId: string) => `${PREFIX}${planId}`;

export function lastPlaces(planId: string): LastPlaces {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key(planId)) ?? "{}");
    return typeof saved === "object" && saved !== null ? saved : {};
  } catch {
    return {};
  }
}

export function rememberPlace(planId: string, place: LastPlaces) {
  try {
    localStorage.setItem(key(planId), JSON.stringify({ ...lastPlaces(planId), ...place }));
  } catch {
    // Without storage, each section opens at its start.
  }
}

const HOME_KEY = "allot-home-plan";

/** The plan the home page opens, and its household's time zone, which decides the month. */
export interface HomePlan {
  planId: string;
  timeZone: string;
}

/** The plan the home page opened last on this device. It's a guess at the next one: `/api/me` decides. */
export function homePlan(): HomePlan | null {
  try {
    const { planId, timeZone } = JSON.parse(localStorage.getItem(HOME_KEY) ?? "{}") as Partial<HomePlan>;
    if (typeof planId !== "string" || !planId || typeof timeZone !== "string") return null;
    // Throws for a time zone this browser doesn't know.
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return { planId, timeZone };
  } catch {
    return null;
  }
}

export function rememberHomePlan(home: HomePlan) {
  try {
    localStorage.setItem(HOME_KEY, JSON.stringify(home));
  } catch {
    // Without storage, the plan's figures wait for `/api/me`.
  }
}

/** Forgets every plan's places, and which plan opens first. */
export function forgetPlaces() {
  localStorage.removeItem(HOME_KEY);
  for (const saved of Object.keys(localStorage)) if (saved.startsWith(PREFIX)) localStorage.removeItem(saved);
}

/** The month last open, or this month. */
export function lastMonthLink(planId: string) {
  const { month } = lastPlaces(planId);
  return month && isMonth(month)
    ? linkOptions({ to: "/plans/$planId/$month", params: { planId, month } })
    : linkOptions({ to: "/plans/$planId", params: { planId } });
}

/** The account last open, unless it's known to be gone. */
export function lastAccountsLink(planId: string, queryClient: QueryClient) {
  const { accountId, view } = lastPlaces(planId).accounts ?? {};
  const known = queryClient.getQueryData(accountsQuery(planId).queryKey)?.accounts;
  if (accountId && (!known || known.some((a) => a.id === accountId)))
    return linkOptions({ to: "/plans/$planId/accounts/$accountId", params: { planId, accountId } });
  return linkOptions({ to: "/plans/$planId/accounts", params: { planId }, search: view === "all" ? { view } : {} });
}

/** The report last open, with its dates and filters. */
export function lastReportLink(planId: string, start: ReportSearch) {
  return linkOptions({ to: "/plans/$planId/reports", params: { planId }, search: lastPlaces(planId).reports ?? start });
}
