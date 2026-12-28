import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useWide } from "../accounts/rows";
import { DevPicker } from "../DevPicker";
import { ApiError } from "../lib/api";
import { lastAccountsLink, lastMonthLink, rememberHomePlan } from "../lib/lastPlace";
import { meQuery } from "../lib/queries";
import { SetupScreen } from "../setup/SetupScreen";

export const Route = createFileRoute("/")({
  component: Home,
});

/** Sets up someone new, or opens the signed-in person's own plan: on the month last open, or on a phone its accounts, to approve what's new. */
function Home() {
  const wide = useWide();
  const queryClient = useQueryClient();
  const me = useQuery(meQuery);
  const [made, setMade] = useState<string | null>(null);
  const planId = me.data?.defaultPlanId ?? me.data?.plans[0]?.id;
  const timeZone = me.data?.household.timeZone;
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
  return <Navigate {...(wide ? lastMonthLink(planId) : lastAccountsLink(planId, queryClient))} replace />;
}
