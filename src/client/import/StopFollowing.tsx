/**
 * The end of following YNAB (technical design §10.7): one last update, what still differs, and then Allot
 * is on its own.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dayLabel } from "../../domain/dates";
import { todayIn } from "../../domain/months";
import { call } from "../lib/api";
import { errorMessage } from "../lib/errorMessage";
import { planApi, planKeys } from "../lib/plan";
import { usePlanSettings } from "../lib/planSettings";
import { meQuery } from "../lib/queries";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";
import { Problem } from "../ui/Problem";
import { reportQuery } from "./report";
import type { UpdateResult } from "./runUpdate";
import type { Followed } from "./useUpdate";
import { count, timeLabel } from "./words";

export function StopFollowing({
  planId,
  followed,
  leaving,
  update,
  onLeave,
  onStay,
}: {
  planId: string;
  followed: Followed;
  leaving: boolean;
  /** How the update on this screen is going, or went. */
  update: "none" | "running" | "failed" | UpdateResult["status"];
  onLeave: () => void;
  onStay: () => void;
}) {
  const today = useToday();
  const { timeZone } = usePlanSettings();
  const queryClient = useQueryClient();
  const report = useQuery({ ...reportQuery(planId), retry: false });
  const stop = useMutation({
    mutationFn: ({ revision, differences }: { revision: number; differences: number }) =>
      call(planApi.import.ynab.stop.$post({ param: { planId }, json: { revision, differences } })),
    // The plan may have changed since the figures were compared: compare again, so the next press has the right ones.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: planKeys.all(planId) }),
        queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
      ]),
  });
  const differ = report.data?.open.length ?? 0;
  const waiting = update === "running" || update === "asking" || report.isFetching;
  const last = `${dayLabel(todayIn(timeZone, followed.updatedAt), today)}, ${timeLabel(followed.updatedAt, timeZone)}`;
  return (
    <Panel aria-labelledby="stop-following" className="flex flex-col items-start gap-3 py-4">
      <div>
        <h2 id="stop-following" className="font-display text-title font-bold">
          Stop following YNAB
        </h2>
        <p className="text-slate">
          Allot updates one last time, then stops following YNAB. After that you can link your banks, import bank files
          and settle up.
        </p>
      </div>
      {!leaving ? (
        <Button isDisabled={update === "running"} onPress={onLeave}>
          Stop following YNAB…
        </Button>
      ) : (
        <>
          <div role="status">
            {update === "running" ? (
              <p>Updating one last time.</p>
            ) : update === "asking" ? (
              <p>Choose the type of each new account above first.</p>
            ) : update === "older" ? (
              <p>
                Allot last updated {last} Choose above whether to update from the older file, or stop now and leave out
                anything newer in YNAB.
              </p>
            ) : update === "done" ? (
              <p>
                {differ === 0
                  ? "Up to date, and every figure matches YNAB."
                  : `Up to date. ${count(differ, "figure")} ${differ === 1 ? "differs" : "differ"} from YNAB, and ${differ === 1 ? "stays as it is" : "stay as they are"} in Allot.`}
              </p>
            ) : (
              <p>
                Allot last updated {last} Enter your access token above and update, or stop now and leave out anything
                newer in YNAB.
              </p>
            )}
          </div>
          {stop.isError && <Problem message={errorMessage(stop.error)} />}
          {report.isError && <Problem message={errorMessage(report.error)} />}
          <div className="flex flex-wrap gap-2">
            <Button
              saves
              variant="primary"
              isDisabled={waiting || stop.isPending || !report.data}
              onPress={() => report.data && stop.mutate({ revision: report.data.revision, differences: differ })}
            >
              {stop.isPending ? "Stopping…" : "Stop following YNAB"}
            </Button>
            <Button isDisabled={stop.isPending} onPress={onStay}>
              Keep following
            </Button>
          </div>
          <p className="text-small text-slate">To follow YNAB again after this, you'd import the plan again.</p>
        </>
      )}
    </Panel>
  );
}
