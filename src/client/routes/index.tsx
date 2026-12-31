import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useWide } from "../accounts/rows";
import { DevPicker } from "../DevPicker";
import { ApiError } from "../lib/api";
import { lastAccountsLink, lastMonthLink, rememberHomePlan } from "../lib/lastPlace";
import { accountsQuery } from "../lib/plan";
import { planStarted } from "../lib/planStarted";
import { meQuery } from "../lib/queries";
import { categoriesQuery } from "../lib/register";
import { SetupScreen } from "../setup/SetupScreen";

export const Route = createFileRoute("/")({
  component: Home,
});

/** Still being read for the first time. After a failed try, or without a connection, there's no waiting for it. */
const awaited = (query: UseQueryResult) => query.isLoading && query.failureCount === 0;

/**
 * Sets up someone new, or opens the signed-in person's own plan: on the month last open, or on a phone its accounts, to
 * approve what's new. Until the plan has an account and a category, a phone opens the month too: what's left to do is there.
 */
function Home() {
  const wide = useWide();
  const queryClient = useQueryClient();
  const me = useQuery(meQuery);
  const [made, setMade] = useState<string | null>(null);
  const planId = me.data?.defaultPlanId ?? me.data?.plans[0]?.id;
  const timeZone = me.data?.household.timeZone;
  // An import that isn't finished says so on every screen.
  const importing = me.data?.plans.find((p) => p.id === planId)?.importing;
  const check = { enabled: !wide && planId !== undefined && !importing };
  const accounts = useQuery({ ...accountsQuery(planId ?? ""), ...check });
  const categories = useQuery({ ...categoriesQuery(planId ?? ""), ...check });
  useEffect(() => {
    if (planId && timeZone) rememberHomePlan({ planId, timeZone });
  }, [planId, timeZone]);
  if (me.isPending) return null;
  if (me.isError) {
    if (me.error instanceof ApiError && me.error.code.startsWith("dev_user_")) return <DevPicker />;
    if (me.error instanceof ApiError && me.error.code === "unknown_user") return <SetupScreen onMade={setMade} />;
    return <p className="p-6 text-negative">{me.error.message}</p>;
  }
  // A new plan opens on the plan itself, on a phone too: that's where it says how to start.
  if (made) return <Navigate to="/plans/$planId" params={{ planId: made }} replace />;
  if (!planId) return <p className="mx-auto max-w-md px-6 py-16">Your household has no plans yet.</p>;
  if (awaited(accounts) || awaited(categories)) return null;
  const onMonth = wide || (!importing && !planStarted(accounts.data?.accounts, categories.data?.groups));
  return <Navigate {...(onMonth ? lastMonthLink(planId) : lastAccountsLink(planId, queryClient))} replace />;
}
