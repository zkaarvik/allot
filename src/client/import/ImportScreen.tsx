/**
 * The Import page (technical design §10, product plan §5.9): connect to YNAB or choose a saved file, look
 * over what comes across, then import it. The browser reads and maps the plan; the Worker checks and
 * stores it. A long history takes more than a day on Cloudflare's free plan: the page waits for the next
 * day by itself, and carries on when it's opened again.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { ProgressBar } from "react-aria-components";
import { ulid } from "ulid";
import { dayLabel } from "../../domain/dates";
import { todayIn } from "../../domain/months";
import { daysToWrite } from "../../domain/ynab/batches";
import { errorMessage } from "../lib/errorMessage";
import { useKept } from "../lib/kept";
import { usePageTitle } from "../lib/pageTitle";
import { planKeys } from "../lib/plan";
import { usePlanSettings } from "../lib/planSettings";
import { meQuery } from "../lib/queries";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { Problem } from "../ui/Problem";
import { SettingsHeader } from "../ui/SettingsHeader";
import { AppDialog } from "../ui/Dialog";
import { Panel } from "../ui/Panel";
import { ImportSteps } from "./ImportSteps";
import { FollowScreen } from "./FollowScreen";
import { useImportLimit } from "./importLimit";
import { uploadStageOf, uploadStages } from "./stages";
import { WorkProgress } from "./WorkProgress";
import { LeavingLosesImport } from "./LeavingLosesImport";
import { forgetUpload, type SavedUpload, savedUpload } from "./savedUpload";
import { Review } from "./ReviewStep";
import { SourceStep } from "./SourceStep";
import { canCarryOn, importStatusQuery, isReplaced, onlyClears, type UploadProgress } from "./upload";
import { type UploadState, useUpload } from "./useUpload";
import { useSource } from "./useSource";
import { useYnabToken } from "./useYnabToken";
import { timeLabel } from "./words";

/** A choice to import when the page would show something else. It lasts past leaving the page only once there's a plan on the way. */
function useChoice(key: string, resumes: boolean): [boolean, (on: boolean) => void] {
  const [before, keepIt] = useKept(key, false);
  const [on, setOn] = useState(before && resumes);
  return [
    on,
    (next) => {
      setOn(next);
      keepIt(next);
    },
  ];
}

const STEP = { connect: "Connect", choose: "Choose", read: "Read", review: "Review" } as const;

export function ImportScreen({ planId }: { planId: string }) {
  usePageTitle("Import from YNAB");
  const me = useQuery(meQuery);
  const planName = me.data?.plans.find((p) => p.id === planId)?.name ?? "this plan";
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // Always asked again: a remembered status may be from before an import started.
  const status = useQuery({ ...importStatusQuery(planId), refetchOnMount: "always" });
  const isCurrent = status.isFetchedAfterMount && !status.isError;
  const ynab = useYnabToken();
  const source = useSource(planId, ynab);
  const resumes = source.state.at !== "connect";
  const [startingOver, setStartingOver] = useChoice(`${planId}/ynab-starting-over`, resumes);
  const [importingAgain, setImportingAgain] = useChoice(`${planId}/ynab-importing-again`, resumes);
  /** The unfinished import whose data this browser has looked for and doesn't have. */
  const [missing, setMissing] = useState<string | null>(null);

  const refresh = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: planKeys.all(planId) }),
        queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
      ]),
    [queryClient, planId],
  );
  const { state, begin, carryOn } = useUpload(
    planId,
    () => {
      // From here a problem is the new import's own, not the one being started over.
      setStartingOver(false);
      void refresh();
    },
    (upload) => {
      void refresh();
      // The plan is empty. Another import may be being chosen meanwhile, so what's chosen stays.
      if (!upload.finish) return;
      source.reset();
      setStartingOver(false);
      setImportingAgain(false);
      // The check against YNAB is the next thing to see.
      void navigate({ to: "/plans/$planId/import/report", params: { planId } });
    },
  );

  // Carries on with an unfinished import as soon as the page opens, when this browser has its data.
  const unfinished = status.data?.upload ?? null;
  const unfinishedId = status.data === undefined ? undefined : (unfinished?.uploadId ?? null);
  const isIdle = useEffectEvent(() => state.status === "idle");
  /** Emptying the plan needs nothing a browser kept, so any browser can carry on with it. */
  const clearUp = useEffectEvent(() => {
    if (!unfinished || !onlyClears(unfinished)) return false;
    void carryOn(clearingUpload(unfinished.uploadId, unfinished.ynabPlanName));
    return true;
  });
  useEffect(() => {
    if (!isCurrent || unfinishedId === undefined || !isIdle()) return;
    if (clearUp()) return;
    let left = false;
    void savedUpload(planId).then((saved) => {
      if (left) return;
      const found = saved !== null && saved.uploadId === unfinishedId;
      if (saved && !found) void forgetUpload(planId);
      setMissing(found ? null : unfinishedId);
      if (saved && found) void carryOn(saved);
    });
    return () => {
      left = true;
    };
    // Only when the page opens or the unfinished import changes: ending one mustn't start it again.
  }, [planId, isCurrent, unfinishedId, carryOn]);

  const stopAndClear = () => {
    source.reset();
    setStartingOver(false);
    setImportingAgain(false);
    void begin(clearingUpload(ulid(), unfinished?.ynabPlanName ?? "YNAB"), {});
  };

  const startOver = () => {
    source.reset();
    setStartingOver(true);
    void refresh();
  };

  // Emptying the plan doesn't stand in the way of choosing another import, which empties it too.
  const aside = startingOver && state.status !== "idle" && state.upload.finish === null;
  const underWay =
    !aside &&
    (state.status === "running" ||
      state.status === "paused" ||
      (state.status === "stopped" && state.started && !startingOver));
  const elsewhere = !underWay && unfinished !== null && missing === unfinished.uploadId && !startingOver;
  const last = status.data?.import ?? null;
  // An import from before Allot could follow YNAB has no plan to read again (technical design §10.6).
  const followed =
    last !== null && last.acceptedAt === null && last.ynabPlanId !== null
      ? { ...last, ynabPlanId: last.ynabPlanId }
      : null;
  const following = !underWay && unfinished === null && followed !== null && !importingAgain && !startingOver;
  const onItsOwn =
    !underWay && unfinished === null && last !== null && last.acceptedAt !== null && !importingAgain && !startingOver;
  const choosing =
    !underWay &&
    !following &&
    !onItsOwn &&
    status.data !== undefined &&
    status.isFetchedAfterMount &&
    (unfinished === null || startingOver);
  return (
    <div className="flex w-full max-w-[860px] flex-col gap-4">
      {onItsOwn ? (
        <SettingsHeader title="YNAB" />
      ) : following ? (
        <SettingsHeader
          title="Following YNAB"
          about={<p>Keep using YNAB, and update {planName} whenever you like. Changes made in Allot are kept.</p>}
        />
      ) : (
        <SettingsHeader
          title="Import from YNAB"
          about={
            <p>
              Copies your accounts, categories and whole history into {planName}. Nothing in YNAB changes.
              {last && ` Everything in ${planName} now is replaced.`}
            </p>
          }
        />
      )}

      {(choosing || (underWay && state.upload.finish !== null)) && (
        <ImportSteps at={underWay ? "Import" : STEP[source.state.at]} />
      )}
      {status.isError && (
        <Panel className="flex flex-col items-start gap-3">
          <Problem message={status.error.message} />
          <Button onPress={() => void status.refetch()}>Try again</Button>
        </Panel>
      )}
      {underWay && state.upload.finish === null && (
        <ClearingPanel
          planId={planId}
          state={state}
          onCarryOn={() => void carryOn(state.upload, state.kept)}
          onStartOver={startOver}
        />
      )}
      {underWay && state.upload.finish !== null && (
        <UploadPanel
          planId={planId}
          state={state}
          onCarryOn={() => void carryOn(state.upload, state.kept)}
          onStop={stopAndClear}
          onStartOver={startOver}
        />
      )}
      <LeavingLosesImport
        loses={
          (state.status === "running" ||
            state.status === "paused" ||
            (state.status === "stopped" && state.started && canCarryOn(state.error))) &&
          !state.kept &&
          state.progress !== null &&
          state.upload.finish !== null
        }
      />
      {elsewhere && unfinished && (
        <Panel aria-labelledby="unfinished-import" className="flex flex-col items-start gap-3 py-4">
          <h2 id="unfinished-import" className="font-display text-title font-bold">
            An import isn't finished
          </h2>
          <p>
            {unfinished.startedBy ?? "Someone"} started importing {unfinished.ynabPlanName}, and this browser doesn't
            have its data. If it was started in another browser, open this page there to carry on. Starting over here
            clears what has arrived.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onPress={startOver}>
              Start the import over
            </Button>
            <StopImport onStop={stopAndClear} />
          </div>
        </Panel>
      )}
      {onItsOwn && (
        <>
          <Imported planId={planId} name={last.ynabPlanName} at={last.importedAt} stoppedAt={last.acceptedAt} />
          <details>
            <summary className="cursor-default font-semibold">Import again</summary>
            <div className="mt-3 flex flex-col items-start gap-3">
              <p className="text-slate">
                This replaces everything in {planName}, with everything done in Allot since. The plan then follows YNAB
                again.
              </p>
              <Button onPress={() => setImportingAgain(true)}>Choose what to import</Button>
            </div>
          </details>
        </>
      )}
      {following && (
        <FollowScreen planId={planId} ynab={ynab} followed={followed} onImportAgain={() => setImportingAgain(true)} />
      )}
      {choosing && (
        <>
          {last && !followed && (
            <Imported planId={planId} name={last.ynabPlanName} at={last.importedAt} stoppedAt={last.acceptedAt} />
          )}
          <SourceStep source={source} ynab={ynab} />
          {source.state.at === "review" && (
            <Review
              planId={planId}
              planName={planName}
              ynab={source.state.plan}
              allowance={status.data.allowance}
              choices={source.state.choices}
              onChoices={source.choose}
              onBack={source.back}
              problem={state.status === "stopped" && !state.started ? state.error : null}
              onImport={(upload, currency, replaceOwnData) => void begin(upload, { currency, replaceOwnData })}
            />
          )}
        </>
      )}
    </div>
  );
}

/** Sends nothing, so it only empties the plan. */
const clearingUpload = (uploadId: string, ynabPlanName: string): SavedUpload => ({
  uploadId,
  ynabPlanName,
  requests: [],
  finish: null,
});

/** After "Stop the import": removing what had arrived, which counts towards Cloudflare's daily limit as saving it does. */
function ClearingPanel({
  planId,
  state,
  onCarryOn,
  onStartOver,
}: {
  planId: string;
  state: Exclude<UploadState, { status: "idle" }>;
  onCarryOn: () => void;
  onStartOver: () => void;
}) {
  const { timeZone } = usePlanSettings();
  const limit = useImportLimit(planId);
  return (
    <Panel aria-labelledby="import-under-way" className="flex flex-col items-start gap-4 py-4">
      <h2 id="import-under-way" className="font-display text-title font-bold">
        {state.status === "running" ? "Emptying the plan" : "The import is stopped"}
      </h2>
      {state.status === "running" && <p role="status">Removing what had arrived from YNAB.</p>}
      {state.status === "paused" && (
        <>
          <p role="status">
            Allot still has to remove some of what had arrived. Deleting counts towards the daily limit of Cloudflare's
            free plan too, and today's is used up. The limit starts again at {timeLabel(state.resumesAt, timeZone)}
          </p>
          <p>
            You don't have to do anything. Allot finishes by itself within a day of that, or as soon as you open this
            page after it. Until then the plan can't be used.
          </p>
        </>
      )}
      {state.status === "stopped" && <Problem message={sentence(errorMessage(state.error))} />}
      {state.status !== "running" && (
        <div className="flex flex-wrap gap-2">
          {state.status === "stopped" && !isReplaced(state.error) && (
            <Button variant="primary" onPress={onCarryOn}>
              Try again
            </Button>
          )}
          <Button onPress={onStartOver}>Import a plan instead</Button>
        </div>
      )}
      {state.status === "paused" && state.ownLimit && (
        <details>
          <summary className="cursor-default font-semibold">Not on Cloudflare's free plan?</summary>
          <div className="mt-3 flex flex-col items-start gap-2">
            <p className="text-slate">
              On the Workers Paid plan or your own computer there's no daily limit, so Allot can finish now. On the free
              plan, turning it off could stop all of Allot until {timeLabel(state.resumesAt, timeZone)}
            </p>
            <Button isDisabled={limit.isPending} onPress={() => limit.mutate(false, { onSuccess: onCarryOn })}>
              Turn off the limit and finish now
            </Button>
            <Problem message={limit.isError ? errorMessage(limit.error) : null} />
          </div>
        </details>
      )}
    </Panel>
  );
}

/** An import under way: how far it is, when it carries on, or what stopped it. */
function UploadPanel({
  planId,
  state,
  onCarryOn,
  onStop,
  onStartOver,
}: {
  planId: string;
  state: Exclude<UploadState, { status: "idle" }>;
  onCarryOn: () => void;
  onStop: () => void;
  onStartOver: () => void;
}) {
  const { timeZone } = usePlanSettings();
  const limit = useImportLimit(planId);
  const replaced = state.status === "stopped" && isReplaced(state.error);
  const retryable = state.status === "stopped" && canCarryOn(state.error);
  const days = state.progress ? daysToWrite(state.progress.total - state.progress.done, 0) : 1;
  if (state.status === "running") {
    return (
      <Panel aria-labelledby="import-under-way" className="py-4">
        <WorkProgress
          id="import-under-way"
          title={`Importing ${state.upload.ynabPlanName}`}
          stages={uploadStages(state.progress)}
          at={uploadStageOf(state.progress)}
          startedAt={state.since}
        >
          <Bar progress={state.progress} />
          <p>
            {state.kept || !state.progress
              ? "Keep this page open. If you leave, the import waits, and carries on when you come back in this browser."
              : "Keep this page open until the import finishes. This browser can't keep the import's data, so leaving means starting over."}{" "}
            When it finishes, Allot checks its figures against YNAB's.
          </p>
        </WorkProgress>
      </Panel>
    );
  }
  return (
    <Panel aria-labelledby="import-under-way" className="flex flex-col gap-4 py-4">
      <h2 id="import-under-way" className="font-display text-title font-bold">
        {state.status === "paused"
          ? `Import paused until ${timeLabel(state.resumesAt, timeZone)}`
          : `Importing ${state.upload.ynabPlanName}`}
      </h2>
      {!replaced && <Bar progress={state.progress} />}
      {state.status === "paused" && (
        <p role="status">
          Allot has saved as much as Cloudflare's free plan allows for now
          {days > 1 && `, and needs about ${days} more days`}.{" "}
          {state.kept
            ? "You can close this page. The import carries on when you open it again in this browser."
            : "Keep this page open: this browser can't keep the import's data."}
        </p>
      )}
      {state.status === "paused" && state.ownLimit && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-small text-slate">
            Leave the limit on if you use Cloudflare's free plan: without it, Allot could stop working until{" "}
            {timeLabel(state.resumesAt, timeZone)} You can turn it off on the Workers Paid plan or your own computer.
          </p>
          <Button isDisabled={limit.isPending} onPress={() => limit.mutate(false, { onSuccess: onCarryOn })}>
            Turn off the limit and carry on
          </Button>
          <Problem message={limit.isError ? errorMessage(limit.error) : null} />
        </div>
      )}
      {state.status === "stopped" && (
        <Problem
          message={`${sentence(errorMessage(state.error))}${retryable ? " What has arrived is kept." : replaced ? "" : " Carrying on would stop here again, so the import has to start over."}`}
        />
      )}
      <div className="flex flex-wrap gap-2">
        {state.status === "stopped" && retryable && (
          <Button variant="primary" onPress={onCarryOn}>
            Carry on importing
          </Button>
        )}
        {state.status === "stopped" && (
          <Button variant={retryable ? "secondary" : "primary"} onPress={onStartOver}>
            Start the import over
          </Button>
        )}
        {!replaced && <StopImport onStop={onStop} waits={state.status === "paused"} />}
      </div>
    </Panel>
  );
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Ends the import and leaves the plan empty, after asking. */
function StopImport({
  onStop,
  waits = false,
}: {
  onStop: () => void;
  /** Today's limit is used up. */
  waits?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button variant="quiet" onPress={() => setAsking(true)}>
        Stop the import
      </Button>
      <AppDialog isOpen={asking} onClose={() => setAsking(false)} title="Stop the import?">
        <p>This clears what has arrived and leaves the plan empty. Nothing in YNAB changes.</p>
        {waits && (
          <p className="mt-3">
            Deleting counts towards today's limit too, so emptying the plan has to wait until the limit starts again.
            You can't use the plan until then.
          </p>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button onPress={() => setAsking(false)}>Keep the import</Button>
          <Button
            saves
            variant="primary"
            onPress={() => {
              setAsking(false);
              onStop();
            }}
          >
            Stop and clear the plan
          </Button>
        </div>
      </AppDialog>
    </>
  );
}

function Bar({ progress }: { progress: UploadProgress | null }) {
  return (
    <ProgressBar
      aria-label="Import progress"
      value={progress?.done ?? 0}
      maxValue={Math.max(1, progress?.total ?? 1)}
      className="flex items-center gap-3"
    >
      {({ percentage }) => (
        <>
          <div className="h-3 flex-1 overflow-hidden rounded-full bg-well">
            <div
              className="h-full rounded-full bg-sage-deep transition-[width] duration-200"
              style={{ width: `${percentage ?? 0}%` }}
            />
          </div>
          <span className="tabular flex-none text-small text-slate">{Math.floor(percentage ?? 0)}%</span>
        </>
      )}
    </ProgressBar>
  );
}

/** The plan's last import, and once it has stopped following YNAB, what to do next. */
function Imported({
  planId,
  name,
  at,
  stoppedAt,
}: {
  planId: string;
  name: string;
  at: number;
  stoppedAt: number | null;
}) {
  const today = useToday();
  const { timeZone } = usePlanSettings();
  const day = (when: number) => dayLabel(todayIn(timeZone, when), today);
  const check = (
    <Link to="/plans/$planId/import/report" params={{ planId }} className="font-semibold underline">
      See the check against YNAB
    </Link>
  );
  if (stoppedAt === null) {
    return (
      <Panel className="flex flex-wrap items-center justify-between gap-3 py-4">
        <p>
          Imported from {name} on {day(at)}.
        </p>
        {check}
      </Panel>
    );
  }
  return (
    <Panel aria-labelledby="on-its-own" className="flex flex-col items-start gap-3 py-4">
      <div>
        <h2 id="on-its-own" className="font-display text-title font-bold">
          No longer following YNAB
        </h2>
        <p>
          Allot stopped following {name} on {day(stoppedAt)}. Link your banks next: Allot matches their transactions
          with the ones from YNAB.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link
          to="/plans/$planId/connections"
          params={{ planId }}
          className="inline-flex min-h-11 items-center rounded-control bg-ink px-4 py-2.5 font-bold text-on-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          Link your banks
        </Link>
        {check}
      </div>
    </Panel>
  );
}
