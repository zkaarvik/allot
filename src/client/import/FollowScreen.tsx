/**
 * A plan that follows YNAB (technical design §10.6): brings in what changed there, and lists what was
 * changed in Allot and kept, each with a way to take YNAB's version instead.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { FileTrigger } from "react-aria-components";
import type { AccountKind } from "../../db/schema";
import { dayLabel } from "../../domain/dates";
import { monthLabel, todayIn } from "../../domain/months";
import type { Kept, PlanChange } from "../../domain/ynab/follow";
import { usePlanSettings } from "../lib/planSettings";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";
import { Panel, rowRule } from "../ui/Panel";
import { Tick } from "../ui/icons";
import { Issues, Kinds, ReadProblem } from "./parts";
import { reportQuery } from "./report";
import { updateStages } from "./stages";
import { count, list, timeLabel } from "./words";
import { SavedFileHelp } from "./SourceStep";
import { StopFollowing } from "./StopFollowing";
import { TokenForm } from "./TokenForm";
import { changesText, type Followed, olderText, useUpdate } from "./useUpdate";
import type { YnabToken } from "./useYnabToken";
import { WorkProgress } from "./WorkProgress";

/** Kept items listed at most, so a long list stays quick. "Use YNAB's version for all" covers the rest. */
const SHOWN = 100;
/** The most changes listed without being asked. */
const OPEN_CHANGES = 10;

export function FollowScreen({
  planId,
  followed,
  ynab,
  onImportAgain,
}: {
  planId: string;
  ynab: YnabToken;
  followed: Followed;
  onImportAgain: () => void;
}) {
  const today = useToday();
  const { timeZone } = usePlanSettings();
  const { state, update, cancel } = useUpdate(planId, followed, ynab);
  const [kinds, setKinds] = useState<Record<string, AccountKind>>({});
  const [leaving, setLeaving] = useState(false);

  const busy = state.status === "running";
  const result = state.status === "ended" ? state.result : null;
  const from = state.status === "ended" ? state.from : null;
  const taking = busy ? (state.from.take ?? []) : [];
  // Taking YNAB's version of something shows on its own row.
  const showing = busy && taking.length === 0;
  return (
    <>
      {showing && (
        <Panel aria-labelledby="updating" className="py-4">
          <WorkProgress
            id="updating"
            title={`Updating from ${followed.ynabPlanName}`}
            stages={updateStages(state.progress, state.from.read ? null : state.from.file ? "file" : "ynab")}
            at={state.progress.stage}
            startedAt={state.since}
          >
            {state.progress.stage === "saving" ? (
              <p>You can use other screens meanwhile. Keep Allot open until it's saved.</p>
            ) : (
              <>
                <p>
                  Nothing in Allot has changed yet. You can use other screens while you wait, as long as Allot stays
                  open.
                </p>
                <Button
                  className="self-start"
                  onPress={() => {
                    cancel();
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
        <div role="status" className="empty:hidden">
          {result?.status === "done" ? (
            <p className="flex items-center gap-2 font-semibold">
              <span
                aria-hidden="true"
                className="grid size-5 flex-none place-items-center rounded-full bg-sage-deep text-ink"
              >
                <Tick className="size-3" />
              </span>
              {changesText(result.counts)}
            </p>
          ) : null}
        </div>
        {state.status === "failed" && <ReadProblem error={state.error} />}
        {result?.status === "blocked" && (
          <Issues title="Fix these in YNAB, then update again" issues={result.errors} tone="error" />
        )}
        {result?.status === "asking" && from && (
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
              isDisabled={busy}
              onPress={() => {
                const chosen = Object.fromEntries(
                  result.accounts.map((a) => [a.id, kinds[a.id] ?? result.suggested[a.id] ?? "chequing"]),
                );
                setKinds((k) => ({ ...k, ...chosen }));
                void update({ ...from, kinds: { ...kinds, ...chosen } });
              }}
            >
              Finish the update
            </Button>
          </section>
        )}
        {result?.status === "older" && from && (
          <section aria-labelledby="older-file" className="flex flex-col items-start gap-3">
            <div>
              <h3 id="older-file" className="font-display text-subtitle font-bold">
                This file is older than the last update
              </h3>
              <p>{olderText(result.counts)}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button saves variant="primary" onPress={() => void update({ ...from, older: true })}>
                Update anyway
              </Button>
              <Button onPress={cancel}>Cancel</Button>
            </div>
          </section>
        )}
        {result?.status === "done" && result.changes.length > 0 && <Changes changes={result.changes} />}
        <Check planId={planId} updated={result?.status === "done" || taking.length > 0} />
        {result?.status === "done" && <NextStep planId={planId} kept={result.kept.length} />}
        {result?.status !== "asking" && result?.status !== "older" && (
          <TokenForm ynab={ynab} busy={busy} action="Update from YNAB" saves onSubmit={() => void update()} />
        )}
      </Panel>

      {result?.status === "done" && result.kept.length > 0 && from && (
        <KeptItems
          kept={result.kept}
          busy={busy}
          taking={taking}
          onTake={(keys) => void update({ ...from, take: keys })}
        />
      )}
      {/* While YNAB's version is being taken there's no result, so the list would jump away. */}
      {busy && taking.length > 0 && <Panel aria-busy="true" className="min-h-[120px]" />}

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
              onSelect={(files) => files?.[0] && void update({ file: files[0] })}
            >
              <Button isDisabled={busy}>Choose a YNAB file</Button>
            </FileTrigger>
            <Button isDisabled={busy} onPress={onImportAgain}>
              Import again
            </Button>
          </div>
        </div>
      </details>

      <StopFollowing
        planId={planId}
        followed={followed}
        leaving={leaving}
        update={state.status === "idle" ? "none" : (result?.status ?? (busy ? "running" : "failed"))}
        onLeave={() => {
          setLeaving(true);
          if (ynab.token && result?.status !== "done" && !busy) void update();
        }}
        onStay={() => setLeaving(false)}
      />
    </>
  );
}

/** What an update changed besides transactions. A long list starts closed. */
function Changes({ changes }: { changes: PlanChange[] }) {
  return (
    <details open={changes.length <= OPEN_CHANGES}>
      <summary className="cursor-default font-semibold">Other changes to the plan</summary>
      <ul className="mt-1">
        {changes.slice(0, SHOWN).map((c, i) => (
          <ChangeRow key={i} change={c} />
        ))}
      </ul>
      {changes.length > SHOWN && (
        <p className="pt-2 text-small text-slate">{count(changes.length - SHOWN, "more change")} not listed.</p>
      )}
    </details>
  );
}

const CHANGED_KIND = {
  account: "Account",
  group: "Category group",
  category: "Category",
  payee: "Payee",
  scheduled: "Scheduled transaction",
  assigned: "Assigned",
  note: "Note",
} as const;

function ChangeRow({ change: c }: { change: PlanChange }) {
  const name = c.name || (c.kind === "note" ? "Month note" : "No payee");
  const where = [CHANGED_KIND[c.kind], c.month && monthLabel(c.month)].filter(Boolean).join(" · ");
  const what =
    c.kind === "assigned"
      ? null
      : c.what === "added"
        ? "Added."
        : c.what === "removed"
          ? "Removed."
          : [c.oldName !== null && `Renamed from ${c.oldName}.`, c.fields.length > 0 && `Changed: ${list(c.fields)}.`]
              .filter(Boolean)
              .join(" ") || "Changed.";
  return (
    <li className={cx("flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2", rowRule())}>
      <div className="min-w-0 flex-1 basis-[200px]">
        <p className="font-semibold">{name}</p>
        <p className="text-small text-slate">
          {where}
          {what && `. ${what}`}
        </p>
      </div>
      {c.from !== null && c.to !== null && (
        <p className="flex flex-wrap gap-x-4 text-small">
          <span>
            <span className="text-slate">Before </span>
            <Money amount={c.from} tone="balance" />
          </span>
          <span>
            <span className="text-slate">Now </span>
            <Money amount={c.to} tone="balance" />
          </span>
        </p>
      )}
    </li>
  );
}

/** What to do once an update is done. */
function NextStep({ planId, kept }: { planId: string; kept: number }) {
  const report = useQuery({ ...reportQuery(planId), retry: false });
  const differ = report.data?.open.length ?? 0;
  return (
    <p>
      {kept > 0
        ? `Next, look over ${count(kept, "item")} changed in Allot, listed below. Anything you leave stays as it is in Allot.`
        : differ > 0
          ? `Next, look over the ${differ === 1 ? "figure that differs" : "figures that differ"}. Update again when something changes in YNAB.`
          : "You're done until something changes in YNAB. Update again then."}{" "}
      <Link to="/plans/$planId" params={{ planId }} className="font-semibold underline">
        Open the plan
      </Link>
    </p>
  );
}

/**
 * Whether Allot's figures match YNAB's, with a link to the whole check. YNAB's are the ones from the last update,
 * which it says until there's been an update here (`updated`): YNAB may have changed since.
 */
function Check({ planId, updated }: { planId: string; updated: boolean }) {
  const report = useQuery({ ...reportQuery(planId), retry: false });
  if (!report.data) return null;
  const open = report.data.open.length;
  const found =
    open === 0
      ? `${updated ? "Every" : "every"} figure matches YNAB.`
      : `${count(open, "figure")} ${open === 1 ? "differs" : "differ"} from YNAB.`;
  return (
    <p>
      {updated ? found : `As of the last update, ${found}`}{" "}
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
