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
import { Code, CodeBlock } from "../ui/Code";
import { cx } from "../ui/cx";
import { Panel, rowRule } from "../ui/Panel";
import { Problem } from "../ui/Problem";
import { ReadProblem, StepTitle } from "./parts";
import { readStages } from "./stages";
import { TokenForm, YNAB_TOKENS } from "./TokenForm";
import type { Source, SourceState } from "./useSource";
import type { YnabToken } from "./useYnabToken";
import { WorkProgress } from "./WorkProgress";
import type { YnabPlanSummary } from "./ynabApi";

/** Which file it takes, and how to make one: YNAB's own export has less in it than its API (docs/importing-from-ynab.md). */
export function SavedFileHelp() {
  return (
    <div className="flex w-full flex-col gap-3">
      <p>
        Choose a YNAB plan you saved with Allot's export command. Its name starts with <Code>ynab-</Code> and ends with{" "}
        <Code>.json</Code>.
      </p>
      <p className="text-slate">
        Allot doesn't use the files from YNAB's own Export Plan, because the import would be worse. They leave out
        account types, scheduled transactions, and the IDs Allot needs to update the plan from YNAB later.
      </p>
      <details>
        <summary className="cursor-default font-semibold">How to make the file</summary>
        <ol className="mt-3 flex list-decimal flex-col gap-3 pl-5">
          <li>
            In YNAB, open{" "}
            <a href={YNAB_TOKENS} target="_blank" rel="noreferrer" className="font-semibold underline">
              Account settings, then Developer settings
            </a>
            . Choose New token, then copy the token.
          </li>
          <li>
            On the computer where you installed Allot, open a terminal in Allot's folder. List your YNAB plans, with
            your token in place of <Code>your-token</Code>:
            <div className="mt-2">
              <CodeBlock>YNAB_TOKEN=your-token npm run ynab:export</CodeBlock>
            </div>
          </li>
          <li>
            Save one of them, with its name in place of <Code>Plan name</Code>:
            <div className="mt-2">
              <CodeBlock>YNAB_TOKEN=your-token npm run ynab:export -- "Plan name"</CodeBlock>
            </div>
          </li>
          <li>
            The file is now in the <Code>private</Code> folder, inside Allot's folder. Choose it here.
          </li>
        </ol>
      </details>
    </div>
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
        <FileDrop onFile={(file) => void source.read(file)} />
        <SavedFileHelp />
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
