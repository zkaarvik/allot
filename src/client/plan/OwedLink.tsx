import { Link } from "@tanstack/react-router";
import { cents } from "../../domain/money";
import type { MonthCategory } from "../lib/plan";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";

interface OwedLinkProps {
  planId: string;
  category: Pick<MonthCategory, "name" | "owed">;
  /** For the end of the words, where the name needs the room. */
  spare?: string;
  className?: string;
}

/**
 * What a category is owed for shared spending that isn't settled yet, or owes (product plan §5.1). It opens Settle up.
 * Owing is quieter: it isn't money in, and it isn't a problem either.
 */
export function OwedLink({ planId, category: { name, owed }, spare, className }: OwedLinkProps) {
  return (
    <Link
      to="/plans/$planId/settle"
      params={{ planId }}
      className={cx(
        "rounded-tab underline-offset-2 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-focus",
        owed > 0 ? "text-inflow" : "text-slate",
        className,
      )}
    >
      <Money amount={cents(Math.abs(owed))} />{" "}
      {owed > 0 ? (
        <>
          owed<span className={spare}> to you</span>
        </>
      ) : (
        "you owe"
      )}
      <span className="sr-only"> for {name}. Open Settle up</span>
    </Link>
  );
}
