/**
 * The first steps of an import, one at a time: connect to YNAB with the person's access token (or choose a file
 * saved earlier), choose a plan, and wait while it's read.
 */
import { useState } from "react";
import { DropZone, FileTrigger, Text } from "react-aria-components";
import { dayLabel } from "../../domain/dates";
import { todayIn } from "../../domain/months";
import { errorMessage } from "../lib/errorMessage";
import { usePlanSettings } from "../lib/planSettings";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { Panel, rowRule } from "../ui/Panel";
import { Problem } from "../ui/Problem";
import { ReadProblem, StepTitle } from "./parts";
import { readStages } from "./stages";
import { TokenForm } from "./TokenForm";
import type { Source, SourceState } from "./useSource";
import type { YnabToken } from "./useYnabToken";
import { WorkProgress } from "./WorkProgress";
import type { YnabPlanSummary } from "./ynabApi";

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

export function SourceStep({ source, ynab }: { source: Source; ynab: YnabToken }) {
  const { state } = source;
  if (state.at === "connect") return <Connect source={source} ynab={ynab} state={state} />;
  if (state.at === "choose")
    return <Choose plans={state.plans} onChoose={(p) => void source.read(p)} onBack={source.reset} />;
  if (state.at === "read") return <Reading source={source} state={state} />;
  return null;
}

function Connect({
  source,
  ynab,
  state: { finding, problem },
}: {
  source: Source;
  ynab: YnabToken;
  state: Extract<SourceState, { at: "connect" }>;
}) {
  const [usingFile, setUsingFile] = useState(false);
  if (usingFile)
    return (
      <Panel aria-labelledby="file-step" className="flex flex-col items-start gap-4 py-4">
        <StepTitle id="file-step">Choose a saved file</StepTitle>
        <SavedFileHelp />
        <FileDrop onFile={(file) => void source.read(file)} />
        <Button variant="quiet" className="-ml-4 sm:-ml-3" onPress={() => setUsingFile(false)}>
          Connect to YNAB instead
        </Button>
      </Panel>
    );
  return (
    <Panel aria-labelledby="source-step" className="flex flex-col gap-4 py-4">
      <h2 id="source-step" className="font-display text-title font-bold">
        Connect to YNAB
      </h2>
      <TokenForm
        ynab={ynab}
        busy={finding}
        action={finding ? "Finding your plans…" : "Find my YNAB plans"}
        onSubmit={() => void source.find()}
      />
      <Problem message={problem ? errorMessage(problem) : null} />
      <Button
        variant="quiet"
        className="-ml-4 self-start sm:-ml-3"
        isDisabled={finding}
        onPress={() => setUsingFile(true)}
      >
        Use a saved file instead
      </Button>
    </Panel>
  );
}

function FileDrop({ onFile }: { onFile: (file: File) => void }) {
  return (
    <DropZone
      getDropOperation={(types) => (types.has("application/json") ? "copy" : "cancel")}
      onDrop={(event) => {
        const item = event.items.find((i) => i.kind === "file");
        if (item?.kind === "file") void item.getFile().then(onFile);
      }}
      className={cx(
        "flex w-full flex-col items-start gap-3 rounded-control border-2 border-dashed border-edge px-4 py-4 outline-none sm:flex-row sm:items-center",
        "data-drop-target:border-ink data-drop-target:bg-raised data-focus-visible:outline-2 data-focus-visible:outline-focus",
      )}
    >
      <FileTrigger
        acceptedFileTypes={["application/json", ".json"]}
        onSelect={(files) => files?.[0] && onFile(files[0])}
      >
        <Button variant="primary" className="flex-none">
          Choose a YNAB file
        </Button>
      </FileTrigger>
      <Text slot="label" className="text-small text-slate">
        Or drop the file here.
      </Text>
    </DropZone>
  );
}

function Choose({
  plans,
  onChoose,
  onBack,
}: {
  plans: YnabPlanSummary[];
  onChoose: (plan: YnabPlanSummary) => void;
  onBack: () => void;
}) {
  const today = useToday();
  const { timeZone } = usePlanSettings();
  return (
    <Panel aria-labelledby="which-plan" className="flex flex-col gap-3 py-4">
      <StepTitle id="which-plan">Which YNAB plan?</StepTitle>
      <ul aria-label="Your YNAB plans">
        {plans.map((p) => (
          <li key={p.id} className={cx("flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2", rowRule())}>
            <span>
              <span className="font-semibold">{p.name}</span>
              {p.lastModified && (
                <span className="ml-2 text-small text-slate">
                  Last changed {dayLabel(todayIn(timeZone, Date.parse(p.lastModified)), today)}
                </span>
              )}
            </span>
            <Button size="small" variant="outline" aria-label={`Choose ${p.name}`} onPress={() => onChoose(p)}>
              Choose this plan
            </Button>
          </li>
        ))}
      </ul>
      <p className="text-slate">Allot only reads it. Nothing is imported until you've looked it over.</p>
      <Button variant="quiet" className="-ml-4 self-start sm:-ml-3" onPress={onBack}>
        Back
      </Button>
    </Panel>
  );
}

function Reading({ source, state }: { source: Source; state: Extract<SourceState, { at: "read" }> }) {
  const { from, progress, since, problem } = state;
  if (problem)
    return (
      <Panel aria-labelledby="reading-plan" className="flex flex-col items-start gap-4 py-4">
        <StepTitle id="reading-plan">Allot couldn't read {from.name}</StepTitle>
        <ReadProblem error={problem} />
        <p>Nothing in Allot has changed.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onPress={() => void source.read(from)}>
            Try again
          </Button>
          <Button onPress={source.back}>Back</Button>
        </div>
      </Panel>
    );
  return (
    <Panel aria-labelledby="reading-plan" className="py-4">
      <WorkProgress
        id="reading-plan"
        title={`Reading ${from.name}`}
        stages={readStages(progress, from instanceof File)}
        at={progress.stage}
        startedAt={since}
      >
        <p>
          Nothing in Allot changes yet: you look the plan over first. You can use other screens while you wait, as long
          as Allot stays open.
        </p>
        <Button className="self-start" onPress={source.back}>
          Cancel
        </Button>
      </WorkProgress>
    </Panel>
  );
}
