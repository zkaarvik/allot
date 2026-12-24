/** Where someone is in an import from YNAB. */
import { cx } from "../ui/cx";
import { Tick } from "../ui/icons";

const STEPS = ["Connect", "Choose", "Read", "Review", "Import"] as const;
export type ImportStep = (typeof STEPS)[number];

export function ImportSteps({ at }: { at: ImportStep | "finished" }) {
  const current = at === "finished" ? STEPS.length : STEPS.indexOf(at);
  return (
    <ol aria-label="Steps of the import" className="flex flex-wrap gap-x-2.5 gap-y-2 sm:gap-x-3.5">
      {STEPS.map((step, i) => (
        <li
          key={step}
          aria-current={i === current ? "step" : undefined}
          className={cx("flex items-center gap-1.5 sm:gap-2", i === current ? "font-bold" : "text-slate")}
        >
          <span
            aria-hidden="true"
            className={cx(
              "tabular grid size-6 flex-none place-items-center rounded-full text-small font-bold",
              i < current ? "bg-sage-deep text-ink" : i === current ? "bg-ink text-on-ink" : "bg-well text-slate",
            )}
          >
            {i < current ? <Tick className="size-3.5" /> : i + 1}
          </span>
          {step}
          {i < current && <span className="sr-only">, finished</span>}
        </li>
      ))}
    </ol>
  );
}
