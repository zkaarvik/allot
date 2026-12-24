/** The household's setting for pausing YNAB imports before D1's free daily limit (technical design §10.4). */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, call } from "../lib/api";
import { meQuery } from "../lib/queries";
import { importStatusQuery } from "./upload";

export const IMPORT_LIMIT_LABEL = "Pause at the daily limit of Cloudflare's free plan";
export const IMPORT_LIMIT_ABOUT =
  "Turn this off on Cloudflare's Workers Paid plan, or on your own computer. On the free plan, going past the limit stops all of Allot until the next day.";

/** Turns the pause on or off, and reads the import's allowance again. */
export function useImportLimit(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (importDailyLimit: boolean) => call(api.me.household.$put({ json: { importDailyLimit } })),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: importStatusQuery(planId).queryKey }),
      ]),
  });
}
