/**
 * Work under way that can take minutes: its stages, the one it's at, and how long it has taken. Reading a plan
 * from YNAB, importing it and updating from it all show this, so waiting never looks like nothing is happening.
 */
import { type ReactNode, useEffect, useState } from "react";
import { cx } from "../ui/cx";
import { Tick } from "../ui/icons";
import { clock } from "./words";

export interface Stage {
  id: string;
  label: string;
  /** Shown while the stage is under way. Given the seconds since the work began, for a wait that gets long. */
  detail?: string | ((seconds: number) => string);
}

/** Looks at the clock instead of counting, since a tab in the background is given fewer ticks. */
function useSecondsSince(startedAt: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

export function WorkProgress({
  id,
  title,
  stages,
  at,
  startedAt,
  children,
}: {
  /** For the heading, so what's around it can be named by it. */
  id: string;
  title: string;
  stages: readonly Stage[];
  /** The `id` of the stage under way. */
  at: string;
  startedAt: number;
  /** What it means for the person, such as whether they can leave, and any buttons. */
  children?: ReactNode;
}) {
  const seconds = useSecondsSince(startedAt);
  const current = stages.findIndex((s) => s.id === at);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-baseline justify-between gap-4">
        <h2 id={id} className="min-w-0 font-display text-title font-bold">
          {title}
        </h2>
        <span className="tabular flex-none text-slate">
          <span className="sr-only">Time so far: </span>
          {clock(seconds)}
        </span>
      </div>
      {/* Only the stage's name is read out: its detail and the clock change too often. */}
      <p role="status" className="sr-only">
        {stages[current]?.label}
      </p>
      <ol aria-label="Progress" className="flex flex-col gap-2.5">
        {stages.map((stage, i) => (
          <li key={stage.id} aria-current={i === current ? "step" : undefined} className="flex items-start gap-3">
            <Mark state={i < current ? "done" : i === current ? "now" : "next"} />
            <div className={cx("min-w-0", i > current && "text-slate")}>
              <p className={cx(i === current && "font-semibold")}>
                {stage.label}
                {i < current && <span className="sr-only">, finished</span>}
              </p>
              {i === current && stage.detail !== undefined && (
                <p className="tabular text-small text-slate">
                  {typeof stage.detail === "string" ? stage.detail : stage.detail(seconds)}
                </p>
              )}
            </div>
          </li>
        ))}
      </ol>
      {children}
    </div>
  );
}

function Mark({ state }: { state: "done" | "now" | "next" }) {
  if (state === "done")
    return (
      <span
        aria-hidden="true"
        className="mt-0.5 grid size-5 flex-none place-items-center rounded-full bg-sage-deep text-ink"
      >
        <Tick className="size-3" />
      </span>
    );
  return (
    <span
      aria-hidden="true"
      className={cx(
        "mt-0.5 size-5 flex-none rounded-full border-[3px]",
        state === "now" ? "animate-spin border-well border-t-ink" : "border-well",
      )}
    />
  );
}
