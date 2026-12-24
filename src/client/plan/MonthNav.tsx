import { Link } from "@tanstack/react-router";
import { addMonths, type Month, monthLabel, monthName } from "../../domain/months";
import { useThisMonth } from "../lib/thisMonth";

/**
 * The month's name between the ways to the months beside it. The name has the same room whatever it is, so the arrows
 * stay under the pointer from month to month. What's below it never moves it either.
 * On a phone it's in the header (PhoneNav.tsx), in the logo's place.
 */
export function MonthNav({ planId, month }: { planId: string; month: Month }) {
  const today = useThisMonth();
  const step =
    "grid size-11 flex-none place-items-center rounded-full bg-nav text-ink outline-none hover:bg-raised focus-visible:outline-2 focus-visible:outline-focus sm:size-7 sm:rounded-control sm:bg-transparent";
  return (
    <div className="relative flex flex-none flex-col items-center max-sm:min-w-0 max-sm:flex-1">
      <div className="flex items-center gap-1 max-sm:w-full">
        <Link
          to="/plans/$planId/$month"
          params={{ planId, month: addMonths(month, -1) }}
          aria-label={monthLabel(addMonths(month, -1))}
          className={step}
        >
          <Chevron direction="left" />
        </Link>
        {/* As wide as "September 2026" on a wider screen, in smaller type where the plan is narrow. */}
        <h1 className="min-w-0 flex-1 text-center font-display text-[1.25rem] leading-none font-bold whitespace-nowrap max-[350px]:text-[0.875rem] sm:w-[150px] sm:flex-none sm:text-hero sm:@max-[440px]/plan:w-[118px] sm:@max-[440px]/plan:text-[1rem]">
          {monthName(month, today)}
        </h1>
        <Link
          to="/plans/$planId/$month"
          params={{ planId, month: addMonths(month, 1) }}
          aria-label={monthLabel(addMonths(month, 1))}
          className={step}
        >
          <Chevron direction="right" />
        </Link>
      </div>
      {month !== today && (
        <Link
          to="/plans/$planId/$month"
          params={{ planId, month: today }}
          className="rounded-tab px-2 text-small font-semibold whitespace-nowrap text-slate underline outline-none hover:text-ink focus-visible:outline-2 focus-visible:outline-focus absolute top-full -mt-2.5 leading-tight max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-top-1 max-sm:after:-bottom-3 sm:-mt-1"
        >
          Back to {monthName(today, today)}
        </Link>
      )}
    </div>
  );
}

function Chevron({ direction }: { direction: "left" | "right" }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4">
      <path
        d={direction === "left" ? "M10 3 5 8l5 5" : "M6 3l5 5-5 5"}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
