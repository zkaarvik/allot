/**
 * The Import page (technical design §10, product plan §5.9): connect to YNAB or choose a saved file, look
 * over what comes across, then import it. The browser reads and maps the plan; the Worker checks and
 * stores it. A long history takes more than a day on Cloudflare's free plan: the page waits for the next
 * day by itself, and carries on when it's opened again.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import { ProgressBar } from "react-aria-components";
import { ulid } from "ulid";
import type { AccountKind } from "../../db/schema";
import { dayLabel } from "../../domain/dates";
import { monthLabel, monthOf, todayIn } from "../../domain/months";
import { daysToWrite, finishBody, uploadRequests } from "../../domain/ynab/batches";
import { kindIsUnsure, mapYnabPlan, type MappedPlan, suggestedKind } from "../../domain/ynab/map";
import type { YnabPlan } from "../../domain/ynab/schema";
import { call } from "../lib/api";
import { errorMessage } from "../lib/errorMessage";
import { usePageTitle } from "../lib/pageTitle";
import { planApi, planKeys } from "../lib/plan";
import { useCurrency, usePlanSettings } from "../lib/planSettings";
import { meQuery } from "../lib/queries";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Problem } from "../ui/Problem";
import { SettingsHeader } from "../ui/SettingsHeader";
import { cx } from "../ui/cx";
import { AppDialog } from "../ui/Dialog";
import { Panel } from "../ui/Panel";
import { CurrencyFix } from "./CurrencyFix";
import { ImportSteps } from "./ImportSteps";
import { FollowScreen } from "./FollowScreen";
import { ImportLimitSetting } from "./ImportLimitSetting";
import { IMPORT_LIMIT_ABOUT, IMPORT_LIMIT_LABEL, useImportLimit } from "./importLimit";
import { Issues, Kinds } from "./parts";
import { LeavingLosesImport } from "./LeavingLosesImport";
import { forgetUpload, savedUpload, type SavedUpload } from "./savedUpload";
import { type SourcePlan, SourceStep } from "./SourceStep";
import { canCarryOn, importStatusQuery, isReplaced, type UploadProgress } from "./upload";
import { type UploadState, useUpload } from "./useUpload";
import { count, list, number, timeLabel } from "./words";

const ownDataQuery = (planId: string) => ({
  queryKey: [...planKeys.all(planId), "import", "own-data"] as const,
  queryFn: () => call(planApi.import.ynab["own-data"].$get({ param: { planId } })),
});

/** What's chosen while looking a plan over. */
interface Choices {
  kinds: Record<string, AccountKind>;
  replace: boolean;
}
const NO_CHOICES: Choices = { kinds: {}, replace: false };

export function ImportScreen({ planId }: { planId: string }) {
  usePageTitle("Import from YNAB");
  const me = useQuery(meQuery);
  const planName = me.data?.plans.find((p) => p.id === planId)?.name ?? "this plan";
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // Always asked again: a remembered status may be from before an import started.
  const status = useQuery({ ...importStatusQuery(planId), refetchOnMount: "always" });
  const isCurrent = status.isFetchedAfterMount && !status.isError;
  const [source, setSourcePlan] = useState<SourcePlan | null>(null);
  /** Kept here, so they're still there when an import couldn't start and the review comes back. */
  const [choices, setChoices] = useState(NO_CHOICES);
  const setSource = useCallback((next: SourcePlan | null) => {
    setSourcePlan(next);
    setChoices(NO_CHOICES);
  }, []);
  const [startingOver, setStartingOver] = useState(false);
  const [importingAgain, setImportingAgain] = useState(false);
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
      setSource(null);
      setStartingOver(false);
      setImportingAgain(false);
      void refresh();
      // The check against YNAB is the next thing to see.
      if (upload.finish) void navigate({ to: "/plans/$planId/import/report", params: { planId } });
    },
  );

  // Carries on with an unfinished import as soon as the page opens, when this browser has its data.
  const unfinished = status.data?.upload ?? null;
  const unfinishedId = status.data === undefined ? undefined : (unfinished?.uploadId ?? null);
  const isIdle = useEffectEvent(() => state.status === "idle");
  useEffect(() => {
    if (!isCurrent || unfinishedId === undefined || !isIdle()) return;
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
    setSource(null);
    setStartingOver(false);
    void begin({ uploadId: ulid(), ynabPlanName: unfinished?.ynabPlanName ?? "YNAB", requests: [], finish: null }, {});
  };

  const startOver = () => {
    setSource(null);
    setStartingOver(true);
    void refresh();
  };

  const underWay =
    state.status === "running" ||
    state.status === "paused" ||
    (state.status === "stopped" && state.started && !startingOver);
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
        <ImportSteps at={underWay ? "Import" : source ? "Review" : "Connect"} />
      )}
      {status.isError && (
        <Panel className="flex flex-col items-start gap-3">
          <Problem message={status.error.message} />
          <Button onPress={() => void status.refetch()}>Try again</Button>
        </Panel>
      )}
      {underWay && (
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
      {following && <FollowScreen planId={planId} followed={followed} onImportAgain={() => setImportingAgain(true)} />}
      {choosing && (
        <>
          {last && !followed && (
            <Imported planId={planId} name={last.ynabPlanName} at={last.importedAt} stoppedAt={last.acceptedAt} />
          )}
          <SourceStep source={source} onSource={setSource} />
          {source && (
            <Review
              key={source.key}
              planId={planId}
              planName={planName}
              ynab={source.plan}
              allowance={status.data.allowance}
              choices={choices}
              onChoices={setChoices}
              problem={state.status === "stopped" && !state.started ? state.error : null}
              onImport={(upload, currency, replaceOwnData) => void begin(upload, { currency, replaceOwnData })}
            />
          )}
        </>
      )}
      {/* Looking a plan over has it where it matters, when the import would take more than a day. */}
      {(following || onItsOwn || (choosing && !source)) && <ImportLimitSetting planId={planId} />}
    </div>
  );
}

/** What comes across, anything Allot has to ask about, and the button that imports it. */
function Review({
  planId,
  planName,
  ynab,
  allowance,
  choices: { kinds, replace },
  onChoices,
  problem,
  onImport,
}: {
  planId: string;
  planName: string;
  ynab: YnabPlan;
  /** Rows written today, and the day's limit: null when it's turned off. */
  allowance: { used: number; limit: number | null };
  choices: Choices;
  onChoices: (change: (choices: Choices) => Choices) => void;
  /** Why the import couldn't start. */
  problem: unknown;
  onImport: (upload: SavedUpload, currency: string, replaceOwnData: boolean) => void;
}) {
  const currency = useCurrency();
  const today = useToday();
  const result = useMemo(() => mapYnabPlan(ynab, { planId, kinds, currency }), [ynab, planId, kinds, currency]);
  const plan = result.ok ? result.plan : null;
  const requests = useMemo(() => (plan ? uploadRequests(plan, monthOf(today)) : []), [plan, today]);
  const limitedDays = daysToWrite(
    requests.reduce((n, r) => n + r.writes, 0),
    allowance.used,
  );
  const days = allowance.limit === null ? 1 : limitedDays;
  const limit = useImportLimit(planId);

  const ownData = useQuery(ownDataQuery(planId));
  const own = ownData.data;
  const ownCount = own ? Object.values(own).reduce((a, b) => a + b, 0) : 0;

  const accounts = ynab.accounts
    .filter((a) => !a.deleted)
    .sort((a, b) => Number(b.on_budget) - Number(a.on_budget) || Number(a.closed) - Number(b.closed));
  const unsure = accounts.filter(kindIsUnsure);
  const sure = accounts.filter((a) => !kindIsUnsure(a));
  const kindList = {
    suggested: Object.fromEntries(accounts.map((a) => [a.id, suggestedKind(a)])),
    kinds,
    onChange: (ynabId: string, kind: AccountKind) =>
      onChoices((c) => ({ ...c, kinds: { ...c.kinds, [ynabId]: kind } })),
  };
  const c = plan?.counts;
  return (
    <Panel aria-labelledby="review-step" className="flex flex-col gap-4 py-4">
      <div>
        <h2 id="review-step" className="font-display text-title font-bold">
          What will be imported
        </h2>
        {c && (
          <p>
            {list([
              count(c.transactions, "transaction"),
              count(c.budgetAccounts + c.trackingAccounts, "account"),
              count(c.categories, "category", "categories"),
            ])}
            {c.firstMonth &&
              c.lastMonth &&
              (c.firstMonth === c.lastMonth
                ? `, in ${monthLabel(c.firstMonth)}`
                : `, from ${monthLabel(c.firstMonth)} to ${monthLabel(c.lastMonth)}`)}
            .
          </p>
        )}
      </div>

      {!result.ok && <Issues title="Fix these before importing" issues={result.errors} tone="error" />}
      {!result.ok && result.errors.some((e) => e.code === "currency") && (
        <CurrencyFix planId={planId} planName={planName} currency={ynab.currency_format.iso_code.toUpperCase()} />
      )}

      {unsure.length > 0 && (
        <section aria-labelledby="unsure-kinds">
          <h3 id="unsure-kinds" className="font-display text-subtitle font-bold">
            {unsure.length === 1 ? "What type is this account?" : "What types are these accounts?"}
          </h3>
          <p className="text-small text-slate">
            YNAB doesn't say exactly, so{" "}
            {unsure.length === 1
              ? "this is a guess. Change it if it's wrong."
              : "these are guesses. Change any that are wrong."}
          </p>
          <Kinds accounts={unsure} {...kindList} />
        </section>
      )}

      <details>
        <summary className="cursor-default font-semibold">
          Details{result.warnings.length > 0 && `: ${count(result.warnings.length, "thing")} left out or changed`}
        </summary>
        <div className="mt-2 flex flex-col gap-4">
          {c && <Facts counts={c} />}
          {result.warnings.length > 0 && <Issues title="Left out or changed" issues={result.warnings} tone="warning" />}
          {sure.length > 0 && (
            <section aria-labelledby="sure-kinds">
              <h3 id="sure-kinds" className="font-display text-subtitle font-bold">
                {unsure.length > 0 ? "Other account types" : "Account types"}
              </h3>
              <Kinds accounts={sure} {...kindList} />
            </section>
          )}
        </div>
      </details>

      {plan && own && ownCount > 0 && (
        <div className="flex flex-col gap-3 rounded-control bg-needs px-4 py-3 text-needs-text">
          <p>
            {planName} already has{" "}
            {list(
              [
                own.accounts > 0 && count(own.accounts, "account"),
                own.categories > 0 && count(own.categories, "category", "categories"),
                own.transactions > 0 && count(own.transactions, "transaction"),
                own.payees > 0 && count(own.payees, "payee"),
                own.scheduled > 0 && count(own.scheduled, "scheduled transaction"),
              ].filter((x): x is string => Boolean(x)),
            )}{" "}
            that didn't come from YNAB. Importing removes them, with the plan's monthly history and notes.
          </p>
          <Checkbox isSelected={replace} onChange={(on) => onChoices((c) => ({ ...c, replace: on }))}>
            Replace everything in {planName}
          </Checkbox>
        </div>
      )}

      {plan && (
        <div className="flex flex-col items-start gap-3">
          <section aria-labelledby="what-to-expect">
            <h3 id="what-to-expect" className="font-display text-subtitle font-bold">
              What to expect
            </h3>
            <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
              <li>
                {days === 1
                  ? "Takes a few minutes."
                  : `Takes about ${days} days, a few minutes each. Cloudflare's free plan limits how much can be saved in a day, so the import waits and carries on the next.`}
              </li>
              <li>
                Keep this page open. If you leave, the import waits, and carries on when you come back in this browser.
              </li>
              <li>You can't use {planName} until the import finishes.</li>
              <li>When it finishes, Allot checks its figures against YNAB's and shows you the result.</li>
            </ul>
          </section>
          {limitedDays > 1 && (
            <Checkbox
              isSelected={allowance.limit !== null}
              isDisabled={limit.isPending}
              onChange={(on) => limit.mutate(on)}
              description={IMPORT_LIMIT_ABOUT}
            >
              {IMPORT_LIMIT_LABEL}
            </Checkbox>
          )}
          <Problem message={limit.isError ? errorMessage(limit.error) : null} />
          <Problem message={problem ? errorMessage(problem) : null} />
          <Button
            saves
            variant="primary"
            isDisabled={ownData.isPending || (ownCount > 0 && !replace)}
            onPress={() =>
              onImport(
                { uploadId: ulid(), ynabPlanName: ynab.name, ynabPlanId: ynab.id, requests, finish: finishBody(plan) },
                currency,
                replace,
              )
            }
          >
            Import {count(plan.counts.transactions, "transaction")}
          </Button>
        </div>
      )}
    </Panel>
  );
}

function Facts({ counts: c }: { counts: MappedPlan["counts"] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
      <Fact term="Budget accounts">{number(c.budgetAccounts)}</Fact>
      <Fact term="Tracking accounts">{number(c.trackingAccounts)}</Fact>
      <Fact term="Closed accounts">{number(c.closedAccounts)}</Fact>
      <Fact term="Categories">
        {number(c.categories)} in {count(c.groups, "group")}
        {c.hiddenCategories > 0 && ` (${number(c.hiddenCategories)} hidden)`}
      </Fact>
      <Fact term="Transfers and splits">
        {count(c.transfers, "transfer")}, {count(c.splits, "split")}
      </Fact>
      <Fact term="To approve">{count(c.toApprove, "transaction")}</Fact>
      <Fact term="Assigned amounts">{number(c.assignments)}</Fact>
      <Fact term="Payees">{number(c.payees)}</Fact>
      <Fact term="Scheduled transactions">{number(c.scheduled)}</Fact>
    </dl>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className={cx("flex items-baseline justify-between gap-4 py-2", "border-t border-rule")}>
      <dt className="text-slate">{term}</dt>
      <dd className="tabular text-right font-semibold">{children}</dd>
    </div>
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
  const clearing = state.upload.finish === null;
  const replaced = state.status === "stopped" && isReplaced(state.error);
  const retryable = state.status === "stopped" && canCarryOn(state.error);
  const days = state.progress ? daysToWrite(state.progress.total - state.progress.done, 0) : 1;
  return (
    <Panel aria-labelledby="import-under-way" className="flex flex-col gap-4 py-4">
      <h2 id="import-under-way" className="font-display text-title font-bold">
        {clearing
          ? "Clearing the plan"
          : state.status === "paused"
            ? `Import paused until ${timeLabel(state.resumesAt, timeZone)}`
            : `Importing ${state.upload.ynabPlanName}`}
      </h2>
      {!clearing && !replaced && <Progress progress={state.progress} />}
      {state.status === "paused" && (
        <p role="status">
          Allot has saved as much as Cloudflare's free plan allows for now
          {!clearing && days > 1 && `, and needs about ${days} more days`}.{" "}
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
      {state.status === "running" && !clearing && (
        <p className="text-slate">
          {state.kept || !state.progress
            ? "Keep this page open. If you leave, the import waits, and carries on when you come back in this browser."
            : "Keep this page open until the import finishes. This browser can't keep the import's data, so leaving means starting over."}{" "}
          When it finishes, Allot checks its figures against YNAB's.
        </p>
      )}
      {state.status === "stopped" && (
        <Problem
          message={`${sentence(errorMessage(state.error))}${retryable ? " What has arrived is kept." : replaced || clearing ? "" : " Carrying on would stop here again, so the import has to start over."}`}
        />
      )}
      {state.status !== "running" && (
        <div className="flex flex-wrap gap-2">
          {state.status === "stopped" && (retryable || (clearing && !replaced)) && (
            <Button variant="primary" onPress={onCarryOn}>
              Carry on importing
            </Button>
          )}
          {state.status === "stopped" && (!clearing || replaced) && (
            <Button variant={retryable ? "secondary" : "primary"} onPress={onStartOver}>
              Start the import over
            </Button>
          )}
          {!clearing && !replaced && <StopImport onStop={onStop} />}
        </div>
      )}
    </Panel>
  );
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Ends the import and leaves the plan empty, after asking. */
function StopImport({ onStop }: { onStop: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button variant="quiet" onPress={() => setAsking(true)}>
        Stop the import
      </Button>
      <AppDialog isOpen={asking} onClose={() => setAsking(false)} title="Stop the import?">
        <p>This clears what has arrived and leaves the plan empty. Nothing in YNAB changes.</p>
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

const STAGES: Record<UploadProgress["stage"], string> = {
  clear: "Getting the plan ready",
  accounts: "Saving accounts",
  categories: "Saving categories",
  payees: "Saving payees",
  transactions: "Saving transactions",
  scheduled: "Saving scheduled transactions",
  assignments: "Saving assigned amounts",
  totals: "Saving monthly totals",
  finish: "Checking that everything arrived",
};

function Progress({ progress }: { progress: UploadProgress | null }) {
  return (
    <ProgressBar
      aria-label="Import progress"
      value={progress?.done ?? 0}
      maxValue={Math.max(1, progress?.total ?? 1)}
      className="flex flex-col gap-1.5"
    >
      {({ percentage }) => (
        <>
          <div className="flex justify-between gap-4 text-small">
            <span role="status" className="font-semibold">
              {progress ? STAGES[progress.stage] : "Starting"}
            </span>
            <span className="tabular text-slate">{Math.floor(percentage ?? 0)}%</span>
          </div>
          <div className="h-3 overflow-hidden rounded-full bg-well">
            <div
              className="h-full rounded-full bg-sage-deep transition-[width] duration-200"
              style={{ width: `${percentage ?? 0}%` }}
            />
          </div>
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
