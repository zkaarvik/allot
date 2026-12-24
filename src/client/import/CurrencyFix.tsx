/** The YNAB plan is in another currency: changes this plan's to it, while it holds no money (technical design §6.5). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { currencyName } from "../../domain/currency";
import { call } from "../lib/api";
import { errorMessage } from "../lib/errorMessage";
import { planApi, planKeys } from "../lib/plan";
import { meQuery } from "../lib/queries";
import { Button } from "../ui/Button";
import { Problem } from "../ui/Problem";

export function CurrencyFix({ planId, planName, currency }: { planId: string; planName: string; currency: string }) {
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: [...planKeys.all(planId), "import", "currency"],
    queryFn: () => call(planApi.settings.$get({ param: { planId } })),
  });
  const change = useMutation({
    mutationFn: () => call(planApi.settings.$put({ param: { planId }, json: { currency } })),
    // The plan's currency comes from there, and the review follows it.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: planKeys.all(planId) }),
      ]),
  });
  if (!settings.data) return null;
  if (settings.data.currencyLocked)
    return (
      <p>{planName} is already in use, so its currency can't change. Make a new plan in Settings, under Household.</p>
    );
  return (
    <div className="flex flex-col items-start gap-2">
      <p>{planName} is still empty, so you can change its currency instead.</p>
      <Button saves variant="primary" isDisabled={change.isPending} onPress={() => change.mutate()}>
        Change {planName} to {currencyName(currency)}
      </Button>
      <Problem message={change.isError ? errorMessage(change.error) : null} />
    </div>
  );
}
