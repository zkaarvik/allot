/** Where someone is in an import from YNAB. */
import { cx } from "../ui/cx";

const STEPS = ["Connect", "Review", "Import", "Check"] as const;
export type ImportStep = (typeof STEPS)[number];

export function ImportSteps({ at }: { at: ImportStep }) {
  const current = STEPS.indexOf(at);
  return (
    <ol aria-label="Steps of the import" className="flex flex-wrap gap-x-2.5 gap-y-2 sm:gap-x-5">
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
            {i < current ? (
              <svg viewBox="0 0 16 16" className="size-3.5">
                <path
                  d="M3.5 8.5l3 3 6-7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ) : (
              i + 1
            )}
          </span>
          {step}
          {i < current && <span className="sr-only">, finished</span>}
        </li>
      ))}
    </ol>
  );
}
