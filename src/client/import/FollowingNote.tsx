/** Above a plan that follows YNAB: how recent it is, and the way to update it. */
import { Link } from "@tanstack/react-router";
import { dayLabel } from "../../domain/dates";
import { todayIn } from "../../domain/months";
import { usePlanSettings } from "../lib/planSettings";
import { useToday } from "../lib/thisMonth";
import { useUpdateState } from "./useUpdate";
import { timeLabel } from "./words";

export function FollowingNote({ planId, updatedAt }: { planId: string; updatedAt: number }) {
  const today = useToday();
  const updating = useUpdateState(planId).status === "running";
  const { timeZone } = usePlanSettings();
  // YnabWorkNote has its own line for an update under way.
  if (updating) return null;
  return (
    <p className="mb-2 flex flex-wrap items-baseline gap-x-3 text-small text-slate">
      <span>
        Following YNAB, updated {dayLabel(todayIn(timeZone, updatedAt), today)}, {timeLabel(updatedAt, timeZone)}
      </span>
      <Link to="/plans/$planId/import" params={{ planId }} className="font-semibold text-ink underline">
        Update from YNAB
      </Link>
    </p>
  );
}
