import { createFileRoute, redirect } from "@tanstack/react-router";
import { monthOf, todayIn } from "../../domain/months";
import { meQuery } from "../lib/queries";

/** A plan opens on this month, in the household's time zone. */
export const Route = createFileRoute("/plans/$planId/")({
  beforeLoad: async ({ params, context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    throw redirect({
      to: "/plans/$planId/$month",
      params: { planId: params.planId, month: monthOf(todayIn(me.household.timeZone, Date.now())) },
      replace: true,
    });
  },
});
