/** Where the YNAB plan comes from: YNAB itself, with the person's access token, or a file saved earlier. */
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { DropZone, FileTrigger, Text } from "react-aria-components";
import { dayLabel } from "../../domain/dates";
import { todayIn } from "../../domain/months";
import type { YnabPlan } from "../../domain/ynab/schema";
import { errorMessage } from "../lib/errorMessage";
import { usePlanSettings } from "../lib/planSettings";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { Problem } from "../ui/Problem";
import { cx } from "../ui/cx";
import { Panel, rowRule } from "../ui/Panel";
import { type PlanFrom, readPlanFrom, Unreadable } from "./readPlan";
import { readStages } from "./stages";
import { TokenForm } from "./TokenForm";
import { useYnabToken } from "./useYnabToken";
import { WorkProgress } from "./WorkProgress";
import { type ReadProgress, ynabPlans } from "./ynabApi";

export interface SourcePlan {
  /** Different each time a plan is read, so choices made for the last one aren't kept. */
  key: string;
  plan: YnabPlan;
}

/** Which file it takes, and how to get one: it isn't the one YNAB's own export makes. */
export function SavedFileHelp({ className }: { className?: string }) {
  return (
    <p className={cx("text-slate", className)}>
      This is the <code>.json</code> file Allot's export script saves in its <code>private</code> folder: run{" "}
      <code>npm run ynab:export</code> where Allot is installed. The export in YNAB's own menu makes a different kind of
      file, which Allot can't read.
    </p>
  );
}

export function SourceStep({
  source,
  onSource,
}: {
  source: SourcePlan | null;
  onSource: (source: SourcePlan | null) => void;
}) {
  const ynab = useYnabToken();
  const today = useToday();
  const { timeZone } = usePlanSettings();

  const [progress, setProgress] = useState<ReadProgress>({ stage: "waiting" });
  const reading = useRef<AbortController | null>(null);
  useEffect(() => () => reading.current?.abort(), []);
  const load = useMutation({
    mutationFn: async (from: PlanFrom): Promise<SourcePlan> => {
      const { signal } = (reading.current = new AbortController());
      setProgress({ stage: from instanceof File ? "checking" : "waiting" });
      return { key: crypto.randomUUID(), plan: await readPlanFrom(from, ynab.token, signal, setProgress) };
    },
    onMutate: () => onSource(null),
    onSuccess: onSource,
    onError: ynab.failed,
  });
  const plans = useMutation({
    mutationFn: () => ynabPlans(ynab.token),
    onError: ynab.failed,
    // With one plan there's nothing to choose.
    onSuccess: (found) => {
      ynab.accepted();
      if (found.length === 1) load.mutate(found[0]!);
    },
  });
  const busy = plans.isPending || load.isPending;

  function connect() {
    load.reset();
    onSource(null);
    plans.mutate();
  }
  const chooseFile = (file: File | undefined) => {
    if (file && !busy) load.mutate(file);
  };

  // Once a plan is read, the review takes over. This keeps the token and the list, for choosing again.
  if (source) {
    return (
      <Panel className="flex flex-wrap items-center justify-between gap-3 py-3">
        <p>
          YNAB plan: <span className="font-semibold">{source.plan.name}</span>
        </p>
        <Button size="small" onPress={() => onSource(null)}>
          Choose another YNAB plan
        </Button>
      </Panel>
    );
  }
  if (load.isPending) {
    return (
      <Panel className="py-4" aria-labelledby="reading-plan">
        <WorkProgress
          id="reading-plan"
          title={`Reading ${load.variables.name}`}
          stages={readStages(progress, load.variables instanceof File)}
          at={progress.stage}
          startedAt={load.submittedAt}
        >
          <p>Nothing in Allot changes yet. You look the plan over first. Leaving this page stops the reading.</p>
          <Button
            className="self-start"
            onPress={() => {
              reading.current?.abort();
              load.reset();
            }}
          >
            Cancel
          </Button>
        </WorkProgress>
      </Panel>
    );
  }
  return (
    <Panel aria-labelledby="source-step" className="flex flex-col gap-4 py-4">
      <h2 id="source-step" className="font-display text-title font-bold">
        Connect to YNAB
      </h2>
      <TokenForm
        ynab={ynab}
        busy={busy}
        action={plans.isPending ? "Finding your plans…" : "Find my YNAB plans"}
        primary={!plans.data}
        onSubmit={connect}
      />

      {plans.data?.length === 0 && <p>YNAB has no plans for that token.</p>}
      {plans.data && plans.data.length > 0 && (
        <section aria-labelledby="which-plan">
          <h3 id="which-plan" className="font-display text-subtitle font-bold">
            Which YNAB plan?
          </h3>
          <ul aria-label="Your YNAB plans">
            {plans.data.map((p) => (
              <li
                key={p.id}
                className={cx("flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2", rowRule())}
              >
                <span>
                  <span className="font-semibold">{p.name}</span>
                  {p.lastModified && (
                    <span className="ml-2 text-small text-slate">
                      Last changed {dayLabel(todayIn(timeZone, Date.parse(p.lastModified)), today)}
                    </span>
                  )}
                </span>
                <Button
                  size="small"
                  variant="outline"
                  isDisabled={busy}
                  aria-label={`Choose ${p.name}`}
                  onPress={() => load.mutate(p)}
                >
                  Choose this plan
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Problem message={plans.isError ? errorMessage(plans.error) : null} />
      {load.isError && (
        <div role="alert" className="text-negative">
          <p>{errorMessage(load.error)}</p>
          {load.error instanceof Unreadable && (
            <ul className="mt-1 list-disc pl-5">
              {load.error.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <details>
        <summary className="cursor-default font-semibold">Use a saved file instead</summary>
        <SavedFileHelp className="mt-2" />
        <DropZone
          isDisabled={busy}
          getDropOperation={(types) => (types.has("application/json") ? "copy" : "cancel")}
          onDrop={(event) => {
            const item = event.items.find((i) => i.kind === "file");
            if (item?.kind === "file") void item.getFile().then(chooseFile);
          }}
          className={cx(
            "mt-2 flex flex-col items-start gap-3 rounded-control border-2 border-dashed border-edge px-4 py-4 outline-none sm:flex-row sm:items-center",
            "data-drop-target:border-ink data-drop-target:bg-raised data-focus-visible:outline-2 data-focus-visible:outline-focus",
          )}
        >
          <FileTrigger acceptedFileTypes={["application/json", ".json"]} onSelect={(files) => chooseFile(files?.[0])}>
            <Button className="flex-none" isDisabled={busy}>
              Choose a YNAB file
            </Button>
          </FileTrigger>
          <Text slot="label" className="text-small text-slate">
            Or drop the file here.
          </Text>
        </DropZone>
      </details>
    </Panel>
  );
}
