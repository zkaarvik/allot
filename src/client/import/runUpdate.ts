/**
 * Brings a plan that follows YNAB up to date (technical design §10.6): reads what Allot holds, compares it
 * with YNAB's plan here in the browser, and sends the differences.
 */
import type { AccountKind } from "../../db/schema";
import type { CurrencyCode } from "../../domain/money";
import type { Month } from "../../domain/months";
import { type Kept, type PlanChange, planUpdate, type UpdateCounts } from "../../domain/ynab/follow";
import { readFollowState } from "../../domain/ynab/followState";
import { type ImportIssue, kindIsUnsure, mapYnabPlan } from "../../domain/ynab/map";
import { packFigures } from "../../domain/ynab/packFigures";
import type { YnabPlan } from "../../domain/ynab/schema";
import { ApiError, call } from "../lib/api";
import { planApi } from "../lib/plan";
import type { ReadPlan } from "./readPlan";

const ynab = planApi.import.ynab;

export type UpdateResult =
  | { status: "done"; counts: UpdateCounts; changes: PlanChange[]; kept: Kept[] }
  /** YNAB has new accounts and doesn't say exactly what they are. */
  | { status: "asking"; accounts: YnabPlan["accounts"]; suggested: Record<string, AccountKind> }
  /** The file is from before the last update, so it would undo changes that came from YNAB since. */
  | { status: "older"; counts: UpdateCounts }
  /** Something in YNAB's plan that Allot can't bring in. */
  | { status: "blocked"; errors: ImportIssue[] };

/** `saving`: requests stored so far. Each leaves the plan whole. */
export type UpdateProgress = { stage: "comparing" } | { stage: "saving"; done: number; total: number };

export interface UpdateOptions {
  currency: CurrencyCode;
  currentMonth: Month;
  /** The types chosen for new accounts, by YNAB ID. */
  kinds?: Record<string, AccountKind>;
  /** What to change to YNAB's version although it was changed in Allot (`Kept.key`). */
  take?: readonly string[];
  /** Asks before an older plan than the last update's changes anything. */
  asksIfOlder?: boolean;
  onProgress?: (progress: UpdateProgress) => void;
  /** Aborted when the person cancels, which is only looked at until the first change is stored. */
  signal?: AbortSignal;
}

const ATTEMPTS = 3;

async function readPlan(planId: string) {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const read = (part: "plan" | "transactions" | "lines") =>
      call(ynab.follow[":part"].$get({ param: { planId, part } }));
    const state = readFollowState(...(await Promise.all([read("plan"), read("transactions"), read("lines")])));
    if (state) return state;
  }
  throw new Error("The plan keeps changing while Allot reads it. Try again in a moment.");
}

export async function runUpdate(
  planId: string,
  { plan, serverKnowledge }: ReadPlan,
  options: UpdateOptions,
): Promise<UpdateResult> {
  for (let attempt = 1; ; attempt++) {
    options.onProgress?.({ stage: "comparing" });
    const state = await readPlan(planId);
    if (attempt === 1) options.signal?.throwIfAborted();
    const kinds: Record<string, AccountKind> = { ...options.kinds };
    for (const a of state.accounts.values()) if (a.ynabId !== null) kinds[a.ynabId] = a.kind;
    const mapped = mapYnabPlan(plan, { planId, currency: options.currency, kinds });
    if (!mapped.ok) return { status: "blocked", errors: mapped.errors };
    const unsure = plan.accounts.filter((a) => !a.deleted && kinds[a.id] === undefined && kindIsUnsure(a));
    if (unsure.length > 0)
      return {
        status: "asking",
        accounts: unsure,
        suggested: Object.fromEntries(mapped.plan.accounts.map((a) => [a.ynabId, a.kind])),
      };

    const { steps, kept, counts, changes } = planUpdate(mapped.plan, state, {
      currentMonth: options.currentMonth,
      take: new Set(options.take),
    });
    const older = state.serverKnowledge !== null && serverKnowledge < state.serverKnowledge;
    if (options.asksIfOlder && older && Object.values(counts).some((n) => n > 0)) return { status: "older", counts };
    let revision = state.revision;
    try {
      for (const [i, step] of steps.entries()) {
        const finish =
          i === steps.length - 1
            ? {
                ynabPlanId: plan.id,
                ynabPlanName: plan.name,
                figures: packFigures(mapped.plan.ynab),
                serverKnowledge,
                counts,
              }
            : null;
        options.onProgress?.({ stage: "saving", done: i, total: steps.length });
        ({ revision } = await call(ynab.update.$post({ param: { planId }, json: { revision, ...step, finish } })));
      }
      return { status: "done", counts, changes, kept };
    } catch (error) {
      // Someone changed the plan meanwhile, or an answer was lost: read it again and send only what's left.
      const again = error instanceof ApiError && ["import_changed", "plan_busy", "network"].includes(error.code);
      if (!again || attempt >= ATTEMPTS) throw error;
    }
  }
}
