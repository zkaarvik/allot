/**
 * The Settle up screen's data (product plan §6.3): the read, the count for the navigation, and the
 * writes. Every write shows its summary with Undo and refreshes the plan, the Settle up screen included.
 */
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { call } from "./api";
import { keyHeader, planApi, usePlanWrite } from "./plan";

const settleApi = planApi.settle;

export type SettleView = InferResponseType<typeof settleApi.$get, 200>;
export type SettledTab = SettleView["settled"][number];
export type SettleItem = SettleView["toShare"][number];

export const settleQuery = (planId: string) =>
  queryOptions({
    queryKey: ["plan", planId, "settle"] as const,
    queryFn: () => call(settleApi.$get({ param: { planId } })),
  });

export type SettlementPreview = InferResponseType<(typeof settleApi.tabs)[":tabId"]["preview"]["$get"], 200>;

export const previewQuery = (planId: string, tabId: string) =>
  queryOptions({
    queryKey: ["plan", planId, "settle", "preview", tabId] as const,
    queryFn: () => call(settleApi.tabs[":tabId"].preview.$get({ param: { planId, tabId } })),
    staleTime: 0,
  });

/** A page of the settlements still in place, newest first. Settle up has only the latest. */
export const settlementsQuery = (planId: string, page: number) =>
  queryOptions({
    queryKey: ["plan", planId, "settle", "settlements", page] as const,
    queryFn: () => call(settleApi.settlements.$get({ param: { planId }, query: { page: String(page) } })),
    placeholderData: keepPreviousData,
  });

/** Which page of the settlements an address asks for. The first isn't in the address. */
export const pageSearch = (page: unknown): { page?: number } =>
  typeof page === "number" && Number.isSafeInteger(page) && page > 1 ? { page } : {};

/** A past settlement, as it was settled. */
export const settlementQuery = (planId: string, settlementId: string) =>
  queryOptions({
    queryKey: ["plan", planId, "settle", "settlement", settlementId] as const,
    queryFn: () => call(settleApi.settlements[":settlementId"].$get({ param: { planId, settlementId } })),
  });

export const settleCountQuery = (planId: string) =>
  queryOptions({
    queryKey: ["plan", planId, "settle", "count"] as const,
    queryFn: () => call(settleApi.count.$get({ param: { planId } })),
  });

export function useSettleWrites(planId: string) {
  const options = { toastErrors: true };
  return {
    move: usePlanWrite(
      planId,
      (json: { itemIds: string[]; tabId: string | null }, key) =>
        call(settleApi.move.$post({ param: { planId }, json }, keyHeader(key))),
      options,
    ),
    addAll: usePlanWrite(planId, (name: string, key) =>
      call(settleApi["add-all"].$post({ param: { planId }, json: { name } }, keyHeader(key))),
    ),
    createTab: usePlanWrite(planId, (name: string, key) =>
      call(settleApi.tabs.$post({ param: { planId }, json: { name } }, keyHeader(key))),
    ),
    updateTab: usePlanWrite(planId, ({ tabId, ...json }: { tabId: string; name?: string; remove?: boolean }, key) =>
      call(settleApi.tabs[":tabId"].$patch({ param: { planId, tabId }, json }, keyHeader(key))),
    ),
    settle: usePlanWrite(planId, ({ tabId, netA }: { tabId: string; netA: number }, key) =>
      call(settleApi.tabs[":tabId"].settle.$post({ param: { planId, tabId }, json: { netA } }, keyHeader(key))),
    ),
    undoSettlement: usePlanWrite(
      planId,
      (settlementId: string, key) =>
        call(settleApi.settlements[":settlementId"].undo.$post({ param: { planId, settlementId } }, keyHeader(key))),
      options,
    ),
    updateItem: usePlanWrite(
      planId,
      (
        {
          itemId,
          ...json
        }: { itemId: string; payerShareBps?: number; sharedAmount?: number; sharedCategoryId?: string | null },
        key,
      ) => call(planApi.shared[":itemId"].$patch({ param: { planId, itemId }, json }, keyHeader(key))),
    ),
  };
}

export type SettleWrites = ReturnType<typeof useSettleWrites>;
