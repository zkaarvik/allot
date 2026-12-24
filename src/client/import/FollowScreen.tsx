/**
 * A plan that follows YNAB (technical design §10.6): brings in what changed there, and lists what was
 * changed in Allot and kept, each with a way to take YNAB's version instead.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { FileTrigger } from "react-aria-components";
import type { AccountKind } from "../../db/schema";
import { dayLabel } from "../../domain/dates";
import { monthLabel, monthOf, todayIn } from "../../domain/months";
import type { Kept, UpdateCounts } from "../../domain/ynab/follow";
import type { YnabPlan } from "../../domain/ynab/schema";
import { errorMessage } from "../lib/errorMessage";
import { planKeys } from "../lib/plan";
import { usePlanSettings } from "../lib/planSettings";
import { meQuery } from "../lib/queries";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { Problem } from "../ui/Problem";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";
import { Panel, rowRule } from "../ui/Panel";
import { Issues, Kinds } from "./parts";
import { readPlanFrom, Unreadable } from "./readPlan";
import { reportQuery } from "./report";
import { runUpdate, type UpdateProgress, type UpdateResult } from "./runUpdate";
import { updateStages } from "./stages";
import { count, list, number, timeLabel } from "./words";
import { SavedFileHelp } from "./SourceStep";
import { StopFollowing } from "./StopFollowing";
import { TokenForm } from "./TokenForm";
import { useYnabToken } from "./useYnabToken";
import { WorkProgress } from "./WorkProgress";
import type { ReadProgress } from "./ynabApi";

export interface Followed {
  ynabPlanId: string;
  ynabPlanName: string;
  updatedAt: number;
}

/** Kept items listed at most, so a long list stays quick. "Use YNAB's version for all" covers the rest. */
const SHOWN = 100;

export function FollowScreen({
  planId,
  followed,
  onImportAgain,
}: {
  planId: string;
  followed: Followed;
  onImportAgain: () => void;
}) {
  const today = useToday();
  const { timeZone, currency } = usePlanSettings();
  const queryClient = useQueryClient();
  const ynab = useYnabToken();
  /** YNAB's plan as last read, for choices made after an update. */
  const [plan, setPlan] = useState<YnabPlan | null>(null);
  const [kinds, setKinds] = useState<Record<string, AccountKind>>({});
  const [leaving, setLeaving] = useState(false);
  const [progress, setProgress] = useState<ReadProgress | UpdateProgress>({ stage: "waiting" });
  const updating = useRef<AbortController | null>(null);

  const update = useMutation({
    mutationFn: async (from: {
      file?: File;
      plan?: YnabPlan;
      take?: string[];
      kinds?: Record<string, AccountKind>;
    }): Promise<UpdateResult> => {
      const { signal } = (updating.current = new AbortController());
      setProgress({ stage: from.plan ? "comparing" : from.file ? "checking" : "waiting" });
      let source = from.plan;
      if (!source) {
        source = await readPlanFrom(
          from.file ?? { id: followed.ynabPlanId, name: followed.ynabPlanName },
          ynab.token,
          signal,
          setProgress,
        );
        if (!from.file) ynab.accepted();
      }
      if (source.id !== followed.ynabPlanId)
        throw new Error(`That's the YNAB plan ${source.name}. This plan follows ${followed.ynabPlanName}.`);
      setPlan(source);
      return runUpdate(planId, source, {
        currency,
        currentMonth: monthOf(today),
        kinds: from.kinds ?? kinds,
        take: from.take ?? [],
        onProgress: setProgress,
        signal,
      });
    },
    onError: ynab.failed,
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: planKeys.all(planId) }),
        queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
      ]),
  });

  const result = update.data;
  const taking = update.isPending ? (update.variables.take ?? []) : [];
  // Taking YNAB's version of something shows on its own row.
  const showing = update.isPending && taking.length === 0;
  return (
    <>
      {showing && (
        <Panel aria-labelledby="updating" className="py-4">
          <WorkProgress
            id="updating"
            title={`Updating from ${followed.ynabPlanName}`}
            stages={updateStages(progress, update.variables.plan ? null : update.variables.file ? "file" : "ynab")}
            at={progress.stage}
            startedAt={update.submittedAt}
          >
            {progress.stage === "saving" ? (
              <p>Keep this page open until it's saved.</p>
            ) : (
              <>
                <p>Nothing in Allot has changed yet.</p>
                <Button
                  className="self-start"
                  onPress={() => {
                    updating.current?.abort();
                    update.reset();
                    setLeaving(false);
                  }}
                >
                  Cancel
                </Button>
              </>
            )}
          </WorkProgress>
        </Panel>
      )}
      <Panel hidden={showing} aria-labelledby="follow-step" className="flex flex-col gap-4 py-4">
        <div>
          <h2 id="follow-step" className="font-display text-title font-bold">
            {followed.ynabPlanName}
          </h2>
          <p>
            Last updated {dayLabel(todayIn(timeZone, followed.updatedAt), today)},{" "}
            {timeLabel(followed.updatedAt, timeZone)}
          </p>
        </div>
        <TokenForm
          ynab={ynab}
          busy={update.isPending}
          action="Update from YNAB"
          saves
          onSubmit={() => update.mutate({})}
        />

        <div role="status" className="empty:hidden">
          {result?.status === "done" ? <p className="font-semibold">{changesText(result.counts)}</p> : null}
        </div>
        {update.isError && (
          <div>
            <Problem message={errorMessage(update.error)} />
            {update.error instanceof Unreadable && (
              <ul className="mt-1 list-disc pl-5 text-negative">
                {update.error.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {result?.status === "blocked" && (
          <Issues title="Fix these in YNAB, then update again" issues={result.errors} tone="error" />
        )}
        {result?.status === "asking" && plan && (
          <section aria-labelledby="new-accounts" className="flex flex-col items-start gap-3">
            <div>
              <h3 id="new-accounts" className="font-display text-subtitle font-bold">
                {result.accounts.length === 1 ? "What type is this new account?" : "What types are these new accounts?"}
              </h3>
              <p className="text-small text-slate">
                YNAB doesn't say exactly, so {result.accounts.length === 1 ? "this is a guess" : "these are guesses"}.
              </p>
            </div>
            <div className="w-full">
              <Kinds
                accounts={result.accounts}
                suggested={result.suggested}
                kinds={kinds}
                onChange={(id, kind) => setKinds((k) => ({ ...k, [id]: kind }))}
              />
            </div>
            <Button
              saves
              variant="primary"
              isDisabled={update.isPending}
              onPress={() => {
                const chosen = Object.fromEntries(
                  result.accounts.map((a) => [a.id, kinds[a.id] ?? result.suggested[a.id] ?? "chequing"]),
                );
                setKinds((k) => ({ ...k, ...chosen }));
                update.mutate({ plan, kinds: { ...kinds, ...chosen } });
              }}
            >
              Finish the update
            </Button>
          </section>
        )}
        <Check planId={planId} />
      </Panel>

      {result?.status === "done" && result.kept.length > 0 && plan && (
        <KeptItems
          kept={result.kept}
          busy={update.isPending}
          taking={taking}
          onTake={(keys) => update.mutate({ plan, take: keys })}
        />
      )}
      {/* While YNAB's version is being taken there's no result, so the list would jump away. */}
      {update.isPending && taking.length > 0 && <Panel aria-busy="true" className="min-h-[120px]" />}

      <StopFollowing
        planId={planId}
        followed={followed}
        leaving={leaving}
        update={update.isPending ? "running" : update.isError ? "failed" : (result?.status ?? "none")}
        onLeave={() => {
          setLeaving(true);
          if (ynab.token && result?.status !== "done" && !update.isPending) update.mutate({});
        }}
        onStay={() => setLeaving(false)}
      />

      <details>
        <summary className="cursor-default font-semibold">Other ways to update</summary>
        <div className="mt-3 flex flex-col items-start gap-3">
          <p className="text-slate">
            You can update from a saved file, or import again. Importing again replaces everything in this plan, with
            any changes made in Allot.
          </p>
          <SavedFileHelp />
          <div className="flex flex-wrap gap-2">
            <FileTrigger
              acceptedFileTypes={["application/json", ".json"]}
              onSelect={(files) => files?.[0] && update.mutate({ file: files[0] })}
            >
              <Button isDisabled={update.isPending}>Choose a YNAB file</Button>
            </FileTrigger>
            <Button isDisabled={update.isPending} onPress={onImportAgain}>
              Import again
            </Button>
          </div>
        </div>
      </details>
    </>
  );
}

function changesText(c: UpdateCounts): string {
  const parts = [
    c.added > 0 && `${number(c.added)} added`,
    c.changed > 0 && `${number(c.changed)} changed`,
    c.removed > 0 && `${number(c.removed)} removed`,
  ].filter((x): x is string => Boolean(x));
  const other = c.other > 0 ? `${count(c.other, "other change")} to the plan` : null;
  if (parts.length === 0) return other ? `Updated: ${other}.` : "Up to date: nothing new in YNAB.";
  return `Updated. Transactions: ${list(parts)}.${other ? ` Also ${other}.` : ""}`;
}

/** Whether Allot's figures match YNAB's as of the last update, with a link to the whole check. */
function Check({ planId }: { planId: string }) {
  const report = useQuery({ ...reportQuery(planId), retry: false });
  if (!report.data) return null;
  const open = report.data.open.length;
  return (
    <p>
      {open === 0
        ? "Every figure matches YNAB."
        : `${count(open, "figure")} ${open === 1 ? "differs" : "differ"} from YNAB.`}{" "}
      <Link to="/plans/$planId/import/report" params={{ planId }} className="font-semibold underline">
        {open === 0 ? "See the check" : "See what differs"}
      </Link>
    </p>
  );
}

function KeptItems({
  kept,
  busy,
  taking,
  onTake,
}: {
  kept: Kept[];
  busy: boolean;
  taking: string[];
  onTake: (keys: string[]) => void;
}) {
  const all = kept.filter((k) => k.canTake).map((k) => k.key);
  return (
    <Panel aria-labelledby="kept-items" className="py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="kept-items" className="font-display text-title font-bold">
            Changed in Allot
          </h2>
          <p className="text-slate">These differ from YNAB. Updates leave them as they are in Allot.</p>
        </div>
        {all.length > 1 && (
          <Button isDisabled={busy} onPress={() => onTake(all)}>
            Use YNAB's version for all
          </Button>
        )}
      </div>
      <ul className="mt-1">
        {kept.slice(0, SHOWN).map((k) => (
          <KeptRow key={k.key} item={k} busy={busy} taking={taking.includes(k.key)} onTake={() => onTake([k.key])} />
        ))}
      </ul>
      {kept.length > SHOWN && (
        <p className="pt-2 text-small text-slate">{count(kept.length - SHOWN, "more item")} not listed.</p>
      )}
    </Panel>
  );
}

const KIND = {
  account: "Account",
  category: "Category",
  transaction: "Transaction",
  scheduled: "Scheduled transaction",
  assigned: "Assigned",
  note: "Note",
} as const;

function KeptRow({
  item: k,
  busy,
  taking,
  onTake,
}: {
  item: Kept;
  busy: boolean;
  taking: boolean;
  onTake: () => void;
}) {
  const today = useToday();
  const name = k.name || (k.kind === "note" ? "Month note" : "No payee");
  const where = [KIND[k.kind], k.account, k.date && dayLabel(k.date, today), k.month && monthLabel(k.month)]
    .filter(Boolean)
    .join(" · ");
  const why = {
    changed: k.fields.length > 0 ? `Different ${list(k.fields)}.` : null,
    deleted: "Deleted in Allot.",
    added: "Only in Allot.",
    removed_in_ynab: "Removed in YNAB, but changed in Allot.",
    on_tab: "Shared and on a tab. Take it off the tab on the Settle up screen to update it.",
  }[k.reason];
  const removes = k.reason === "added" || k.reason === "removed_in_ynab";
  return (
    <li className={cx("flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3", rowRule())}>
      <div className="min-w-0 flex-1 basis-[240px]">
        <p className="font-semibold">{name}</p>
        <p className="text-small text-slate">
          {where}
          {why && `. ${why}`}
        </p>
      </div>
      {(k.ours !== null || k.theirs !== null) && (
        <p className="flex flex-wrap gap-x-4 text-small">
          {k.ours !== null && (
            <span>
              <span className="text-slate">Allot </span>
              <Money amount={k.ours} tone="balance" />
            </span>
          )}
          {k.theirs !== null && k.theirs !== k.ours && (
            <span>
              <span className="text-slate">YNAB </span>
              <Money amount={k.theirs} tone="balance" />
            </span>
          )}
        </p>
      )}
      {k.canTake && (
        <Button
          size="small"
          variant="outline"
          isDisabled={busy}
          aria-label={removes ? `Remove ${name} from Allot` : `Use YNAB's version of ${name}`}
          onPress={onTake}
        >
          {taking ? "Updating…" : removes ? "Remove from Allot" : "Use YNAB's version"}
        </Button>
      )}
    </li>
  );
}
