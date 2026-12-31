/** An update from YNAB: reading the plan there, comparing it, and saving what changed. It carries on when the page is left. */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { AccountKind } from "../../db/schema";
import { monthOf } from "../../domain/months";
import type { UpdateCounts } from "../../domain/ynab/follow";
import { keep, kept, useKept } from "../lib/kept";
import { planKeys } from "../lib/plan";
import { useCurrency } from "../lib/planSettings";
import { meQuery } from "../lib/queries";
import { useToday } from "../lib/thisMonth";
import { showToast } from "../lib/toast";
import { type ReadPlan, readPlanFrom } from "./readPlan";
import { runUpdate, type UpdateProgress, type UpdateResult } from "./runUpdate";
import type { YnabToken } from "./useYnabToken";
import { isWatching, newsKey, startWork, stopWork, tellNews } from "./work";
import { count, list, number } from "./words";
import type { ReadProgress } from "./ynabApi";

export interface Followed {
  ynabPlanId: string;
  ynabPlanName: string;
  updatedAt: number;
}

interface From {
  /** Kept with what was read from it, so a file is still known to be one. */
  file?: File;
  /** YNAB's plan as last read, for choices made after an update. */
  read?: ReadPlan;
  /** What to change to YNAB's version (`Kept.key`). */
  take?: string[];
  kinds?: Record<string, AccountKind>;
  /** The person agreed to update from a file older than the last update. */
  older?: true;
}

export type UpdateState =
  | { status: "idle" }
  | { status: "running"; from: From; progress: ReadProgress | UpdateProgress; since: number }
  | { status: "failed"; error: unknown }
  | { status: "ended"; result: UpdateResult; from: From & { read: ReadPlan } };

const IDLE: UpdateState = { status: "idle" };
const keyOf = (planId: string) => `${planId}/ynab-update`;

/** How a plan's update is going, on any screen. */
export const useUpdateState = (planId: string) => useKept<UpdateState>(keyOf(planId), IDLE)[0];

export function useUpdate(planId: string, followed: Followed, ynab: YnabToken) {
  const key = keyOf(planId);
  const [state, setState] = useKept<UpdateState>(key, IDLE);
  const queryClient = useQueryClient();
  const currency = useCurrency();
  const currentMonth = monthOf(useToday());

  // What an update did has been seen once the page is left, and goes out of date. A question it asks stays. React
  // may run this and mount the same screen again at once, in development, so it waits a moment first.
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(leaving.current);
    return () => {
      leaving.current = setTimeout(() => {
        const now = kept<UpdateState>(key, IDLE);
        const asks = now.status === "ended" && ["asking", "older"].includes(now.result.status);
        // It ended as the page was being left, so nobody has seen it yet.
        const unseen = kept(newsKey(planId), false);
        if (now.status !== "running" && !asks && !unseen) keep<UpdateState>(key, IDLE, IDLE);
      });
    };
  }, [key, planId]);

  async function update(from: From = {}) {
    const signal = startWork(key);
    const since = Date.now();
    const show = (progress: ReadProgress | UpdateProgress) => {
      if (!signal.aborted) setState({ status: "running", from, progress, since });
    };
    show({ stage: from.read ? "comparing" : from.file ? "checking" : "waiting" });
    let ended: UpdateState;
    try {
      let { read } = from;
      if (!read) {
        const source = from.file ?? { id: followed.ynabPlanId, name: followed.ynabPlanName };
        read = await readPlanFrom(source, ynab.token, signal, show);
        if (!from.file) ynab.accepted();
      }
      if (read.plan.id !== followed.ynabPlanId)
        throw new Error(`That's the YNAB plan ${read.plan.name}. This plan follows ${followed.ynabPlanName}.`);
      const { kinds, take } = from;
      const result = await runUpdate(planId, read, {
        currency,
        currentMonth,
        ...(kinds && { kinds }),
        ...(take && { take }),
        asksIfOlder: from.file !== undefined && !from.older,
        onProgress: show,
        signal,
      });
      ended = { status: "ended", result, from: { ...from, read } };
    } catch (error) {
      if (signal.aborted) return;
      ynab.failed(error);
      ended = { status: "failed", error };
    }
    // Some of it may be saved when it failed.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: planKeys.all(planId) }),
      queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
    ]);
    if (signal.aborted) return;
    setState(ended);
    if (ended.status !== "ended" || ended.result.status !== "done") tellNews(planId);
    else if (!isWatching(planId)) showToast({ message: changesText(ended.result.counts) });
  }

  const cancel = () => {
    stopWork(key);
    setState(IDLE);
  };
  return { state, update, cancel };
}

export function changesText(c: UpdateCounts): string {
  const { transactions, other } = changesIn(c);
  if (!transactions) return other ? `Updated: ${other}.` : "Up to date: nothing new in YNAB.";
  return `Updated. Transactions: ${transactions}.${other ? ` Also ${other}.` : ""}`;
}

/** What updating from a file older than the last update would do. */
export function olderText(c: UpdateCounts): string {
  const { transactions, other } = changesIn(c);
  const undoes = "Updating from this file undoes newer changes from YNAB";
  if (!transactions) return `${undoes}: ${other}.`;
  return `${undoes}. Transactions: ${transactions}.${other ? ` Also ${other}.` : ""}`;
}

function changesIn(c: UpdateCounts) {
  const parts = [
    c.added > 0 && `${number(c.added)} added`,
    c.changed > 0 && `${number(c.changed)} changed`,
    c.removed > 0 && `${number(c.removed)} removed`,
  ].filter((x): x is string => Boolean(x));
  const other = c.other > 0 ? `${count(c.other, "other change")} to the plan` : null;
  return { transactions: parts.length > 0 ? list(parts) : null, other };
}
