/** Server data for the plan's activity: every change to it, newest first (technical design §12). */
import { infiniteQueryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { call } from "./api";
import { planApi, planKeys } from "./plan";

export type ActivityEntry = InferResponseType<typeof planApi.activity.$get, 200>["entries"][number];

const PAGE = 50;

export const activityQuery = (planId: string) =>
  infiniteQueryOptions({
    queryKey: [...planKeys.all(planId), "activity"] as const,
    queryFn: ({ pageParam }) =>
      call(
        planApi.activity.$get({
          param: { planId },
          query: { limit: String(PAGE), ...(pageParam ? { before: String(pageParam) } : {}) },
        }),
      ),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.entries.length < PAGE ? undefined : last.entries.at(-1)?.at),
  });
