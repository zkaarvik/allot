/** Scheduled transactions on the client (product plan §5.3): the list, its writes, and entering what's due. */
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InferRequestType, InferResponseType } from "hono/client";
import { useEffect, useRef } from "react";
import type { ScheduleFrequency } from "../../domain/schedule";
import { call } from "./api";
import { keyHeader, planApi, usePlanWrite } from "./plan";
import { refreshPlan } from "./refreshPlan";
import { useToday } from "./thisMonth";
import { showToast } from "./toast";

const scheduledApi = planApi.scheduled;
export type ScheduledItem = InferResponseType<typeof scheduledApi.$get, 200>["scheduled"][number];
export type ScheduleBody = InferRequestType<typeof scheduledApi.$post>["json"];

export const scheduledQuery = (planId: string) =>
  queryOptions({
    queryKey: ["plan", planId, "scheduled"] as const,
    queryFn: () => call(scheduledApi.$get({ param: { planId } })),
  });

/** How often, as people say it. */
export const repeatNames: Record<ScheduleFrequency, string> = {
  never: "Doesn't repeat",
  daily: "Every day",
  weekly: "Every week",
  everyOtherWeek: "Every two weeks",
  twiceAMonth: "Twice a month",
  every4Weeks: "Every four weeks",
  monthly: "Every month",
  everyOtherMonth: "Every two months",
  every3Months: "Every three months",
  every4Months: "Every four months",
  twiceAYear: "Twice a year",
  yearly: "Every year",
  everyOtherYear: "Every two years",
};
export const repeatOptions = (Object.keys(repeatNames) as ScheduleFrequency[]).map((id) => ({
  id,
  name: repeatNames[id],
}));

export function useScheduledWrites(planId: string) {
  const fromMenu = { toastErrors: true };
  const one = (scheduledId: string) => ({ param: { planId, scheduledId } });
  return {
    create: usePlanWrite(planId, (json: ScheduleBody, key) =>
      call(scheduledApi.$post({ param: { planId }, json }, keyHeader(key))),
    ),
    update: usePlanWrite(planId, ({ id, body }: { id: string; body: ScheduleBody }, key) =>
      call(scheduledApi[":scheduledId"].$put({ ...one(id), json: body }, keyHeader(key))),
    ),
    remove: usePlanWrite(
      planId,
      (id: string, key) => call(scheduledApi[":scheduledId"].$delete(one(id), keyHeader(key))),
      fromMenu,
    ),
    enter: usePlanWrite(
      planId,
      (id: string, key) => call(scheduledApi[":scheduledId"].enter.$post(one(id), keyHeader(key))),
      fromMenu,
    ),
    skip: usePlanWrite(
      planId,
      (id: string, key) => call(scheduledApi[":scheduledId"].skip.$post(one(id), keyHeader(key))),
      fromMenu,
    ),
  };
}

/**
 * Enters what's due when the plan opens, or when midnight passes with it open, in case the daily run
 * hasn't yet. Tried once for each reading of the list: if it fails, the next reading or the daily run does it.
 */
export function useEnterDue(planId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const today = useToday();
  const scheduled = useQuery({ ...scheduledQuery(planId), enabled });
  const { data, dataUpdatedAt, refetch } = scheduled;
  const day = useRef(today);
  useEffect(() => {
    if (day.current === today || !enabled) return;
    day.current = today;
    void refetch();
  }, [today, enabled, refetch]);

  const tried = useRef(0);
  const due = data?.due ?? 0;
  useEffect(() => {
    if (!enabled || due === 0 || tried.current === dataUpdatedAt) return;
    tried.current = dataUpdatedAt;
    call(scheduledApi.due.$post({ param: { planId } }))
      .then(async ({ result }) => {
        if (result) showToast({ message: result.summary });
        await refreshPlan(queryClient, planId, result ?? undefined);
      })
      .catch(() => {});
  }, [queryClient, planId, dataUpdatedAt, enabled, due]);
}
