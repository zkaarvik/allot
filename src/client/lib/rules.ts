/** Server data for payee rules (product plan §5.4): the list, and the writes that change it. */
import { queryOptions } from "@tanstack/react-query";
import type { InferRequestType, InferResponseType } from "hono/client";
import { call } from "./api";
import { keyHeader, planApi, usePlanWrite } from "./plan";

export type Rule = InferResponseType<typeof planApi.rules.$get, 200>["rules"][number];
export type RuleBody = InferRequestType<typeof planApi.rules.$post>["json"];
export type RuleMatch = RuleBody["match"];

export const ruleKeys = {
  /** Under the plan's key, so every write's refresh of the plan refreshes the rules too. */
  rules: (planId: string) => ["plan", planId, "rules"] as const,
};

export const rulesQuery = (planId: string) =>
  queryOptions({
    queryKey: ruleKeys.rules(planId),
    queryFn: () => call(planApi.rules.$get({ param: { planId } })),
  });

/** How each kind of match reads in a sentence: "Bank text contains …". */
export const matchWords: Record<RuleMatch, string> = {
  contains: "contains",
  starts_with: "starts with",
  exact: "is exactly",
};

export function useRuleWrites(planId: string) {
  const create = usePlanWrite(planId, (json: RuleBody, key) =>
    call(planApi.rules.$post({ param: { planId }, json }, keyHeader(key))),
  );
  const update = usePlanWrite(planId, ({ ruleId, ...json }: RuleBody & { ruleId: string }, key) =>
    call(planApi.rules[":ruleId"].$put({ param: { planId, ruleId }, json }, keyHeader(key))),
  );
  const remove = usePlanWrite(
    planId,
    (ruleId: string, key) => call(planApi.rules[":ruleId"].$delete({ param: { planId, ruleId } }, keyHeader(key))),
    {
      toastErrors: true,
    },
  );
  const fromHistory = usePlanWrite(
    planId,
    (_: null, key) => call(planApi.rules["from-history"].$post({ param: { planId } }, keyHeader(key))),
    {
      toastErrors: true,
    },
  );
  return { create, update, remove, fromHistory };
}
