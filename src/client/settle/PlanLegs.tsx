import type { ReactNode } from "react";
import { cents } from "../../domain/money";
import type { SettlementPreview } from "../lib/settle";
import { Money } from "../ui/Money";

type Leg = SettlementPreview["legs"][number];

/** A settlement's transaction in each plan, with its line for each category. `empty` says why a plan has none. */
export function PlanLegs({
  legs,
  planId,
  empty,
}: {
  legs: readonly Leg[];
  planId: string;
  empty: (leg: Leg) => ReactNode;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {legs.map((leg) => (
        <section
          key={leg.planId}
          aria-label={`In ${leg.personName}'s plan`}
          className="rounded-control border-[1.5px] border-rule p-3"
        >
          <h3 className="font-semibold">{leg.planId === planId ? "In your plan" : `In ${leg.personName}'s plan`}</h3>
          {leg.lines.length === 0 ? (
            <p className="mt-1 text-small text-slate">{empty(leg)}</p>
          ) : (
            <>
              <p className="mt-1 flex justify-between gap-3 text-small">
                <span>
                  {leg.payee}, {leg.accountName ?? "no settlement account"}
                </span>
                <Money amount={cents(leg.amount)} tone="flow" className="font-semibold" />
              </p>
              <ul className="mt-1">
                {leg.lines.map((line) => (
                  <li key={line.categoryId} className="flex justify-between gap-3 text-small text-slate">
                    <span>{line.categoryName}</span>
                    <Money amount={cents(line.amount)} tone="flow" />
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      ))}
    </div>
  );
}
