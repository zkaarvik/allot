/** The start of an import: finding the plans in YNAB, choosing one and reading it, up to a plan to look over. */
import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountKind } from "../../db/schema";
import type { YnabPlan } from "../../domain/ynab/schema";
import { type PlanFrom, readPlanFrom } from "./readPlan";
import type { YnabToken } from "./useYnabToken";
import { type ReadProgress, YnabError, type YnabPlanSummary, ynabPlans } from "./ynabApi";

/** What's chosen while looking a plan over. */
export interface Choices {
  kinds: Record<string, AccountKind>;
  replace: boolean;
}

export type SourceState =
  | { at: "connect"; finding: boolean; problem: unknown }
  | { at: "choose"; plans: YnabPlanSummary[] }
  /** `problem`: why the reading stopped, or null while it's going. */
  | { at: "read"; from: PlanFrom; progress: ReadProgress; since: number; problem: unknown }
  /** The choices are kept here, so they're still there when an import couldn't start and the review comes back. */
  | { at: "review"; plan: YnabPlan; choices: Choices };

const CONNECT: SourceState = { at: "connect", finding: false, problem: null };

export function useSource(ynab: YnabToken) {
  const [state, setState] = useState(CONNECT);
  /** The plans YNAB listed, for choosing another. */
  const [plans, setPlans] = useState<YnabPlanSummary[] | null>(null);
  const working = useRef<AbortController | null>(null);
  useEffect(() => () => working.current?.abort(), []);
  const { token, accepted, failed } = ynab;

  const read = useCallback(
    async (from: PlanFrom) => {
      working.current?.abort();
      const { signal } = (working.current = new AbortController());
      const since = Date.now();
      const show = (progress: ReadProgress, problem: unknown = null) => {
        if (!signal.aborted) setState({ at: "read", from, progress, since, problem });
      };
      const first: ReadProgress = { stage: from instanceof File ? "checking" : "waiting" };
      show(first);
      try {
        const plan = await readPlanFrom(from, token, signal, show);
        setState({ at: "review", plan, choices: { kinds: {}, replace: false } });
      } catch (error) {
        if (signal.aborted) return;
        failed(error);
        if (error instanceof YnabError && error.needsToken) setState({ at: "connect", finding: false, problem: error });
        else show(first, error);
      }
    },
    [token, failed],
  );

  const find = useCallback(async () => {
    working.current?.abort();
    const { signal } = (working.current = new AbortController());
    setState({ at: "connect", finding: true, problem: null });
    try {
      const found = await ynabPlans(token, { signal });
      signal.throwIfAborted();
      accepted();
      setPlans(found);
      if (found.length === 0) throw new Error("YNAB has no plans for that token.");
      // With one plan there's nothing to choose.
      if (found.length === 1) await read(found[0]!);
      else setState({ at: "choose", plans: found });
    } catch (error) {
      if (signal.aborted) return;
      failed(error);
      setState({ at: "connect", finding: false, problem: error });
    }
  }, [token, accepted, failed, read]);

  /** Back to the choice of plan when there was one, stopping any reading. */
  const back = useCallback(() => {
    working.current?.abort();
    setState(plans && plans.length > 1 ? { at: "choose", plans } : CONNECT);
  }, [plans]);

  const reset = useCallback(() => {
    working.current?.abort();
    setPlans(null);
    setState(CONNECT);
  }, []);

  const choose = useCallback(
    (change: (choices: Choices) => Choices) =>
      setState((s) => (s.at === "review" ? { ...s, choices: change(s.choices) } : s)),
    [],
  );

  return { state, find, read, back, reset, choose };
}

export type Source = ReturnType<typeof useSource>;
