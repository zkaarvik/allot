import { infiniteQueryOptions, useInfiniteQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import type { InferResponseType } from "hono/client";
import { type BigChange, bigChange } from "../../domain/activity";
import { dayLabel } from "../../domain/dates";
import { todayIn } from "../../domain/months";
import { usePageTitle } from "../lib/pageTitle";
import { usePlanSettings } from "../lib/planSettings";
import { call } from "../lib/api";
import { planApi, planKeys, useUndo } from "../lib/plan";
import { useToday } from "../lib/thisMonth";
import { hasKeyboard, redoKeys, undoKeys } from "../lib/undoKey";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { Key } from "../ui/Key";
import { Panel, rowRule } from "../ui/Panel";
import { headingClass, titleRowClass } from "../ui/StickyHeader";
import { activityDays, type ActivityRow } from "./rows";

type Entry = InferResponseType<typeof planApi.activity.$get, 200>["entries"][number];

const PAGE = 50;

const activityQuery = (planId: string) =>
  infiniteQueryOptions({
    queryKey: [...planKeys.all(planId), "activity"] as const,
    queryFn: ({ pageParam }) =>
      call(
        planApi.activity.$get({
          param: { planId },
          query: { limit: String(PAGE), ...(pageParam ? { before: String(pageParam) } : {}) },
        }),
      ),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.entries.length < PAGE ? undefined : last.entries.at(-1)?.at),
  });

/**
 * Every change to the plan, newest first, with Undo (technical design §12): one list, with each day's name staying
 * at the top while its changes scroll.
 */
export function ActivityScreen({ planId }: { planId: string }) {
  usePageTitle("Activity");
  const { timeZone } = usePlanSettings();
  const activity = useInfiniteQuery(activityQuery(planId));
  const undo = useUndo(planId);
  const today = useToday();
  const days = useMemo(
    () => activityDays(activity.data?.pages.flatMap((p) => p.entries) ?? [], (at) => todayIn(timeZone, at)),
    [activity.data, timeZone],
  );

  return (
    <main className="flex w-full flex-col gap-[18px] sm:gap-3">
      <div className={titleRowClass}>
        <div className="sm:flex sm:items-baseline sm:gap-x-3">
          {/* A phone has the name in its header. */}
          <h1 className={cx(headingClass, "max-sm:sr-only")}>Activity</h1>
          <p className="text-small text-slate">Every change to the plan, newest first.</p>
        </div>
        {hasKeyboard() && (
          <p className="ml-auto flex gap-x-3 text-small text-slate max-sm:hidden">
            <Key keys={undoKeys()}>undoes your last change</Key>
            <Key keys={redoKeys()}>redoes it</Key>
          </p>
        )}
      </div>
      {activity.isPending ? (
        <Panel aria-busy="true" className="h-[240px]" />
      ) : activity.isError ? (
        <Panel>
          <p className="text-negative">{activity.error.message}</p>
          <Button className="mt-3" onPress={() => void activity.refetch()}>
            Try again
          </Button>
        </Panel>
      ) : days.length === 0 ? (
        <Panel>
          <p className="text-slate">No changes yet.</p>
        </Panel>
      ) : (
        <Panel className="pt-1.5 pb-1.5">
          {days.map((day) => (
            <section key={day.date} aria-labelledby={`day-${day.date}`} className="not-first:mt-3">
              <h2
                id={`day-${day.date}`}
                className="sticky top-[var(--status-bar,env(safe-area-inset-top))] z-10 flex min-h-10 items-center border-b border-rule bg-chalk font-display text-subtitle font-bold sm:min-h-8"
              >
                {day.date === today ? "Today" : dayLabel(day.date, today)}
              </h2>
              <ul>
                {day.rows.map((row) => (
                  // By the first of them, so a row that's open stays open when a newer change joins it.
                  <Row key={(row.earlier.at(-1) ?? row.entry).id} row={row} onUndo={undo} />
                ))}
              </ul>
            </section>
          ))}
        </Panel>
      )}
      {activity.hasNextPage && (
        <Button
          className="self-center"
          isDisabled={activity.isFetchingNextPage}
          onPress={() => void activity.fetchNextPage()}
        >
          Show earlier activity
        </Button>
      )}
    </main>
  );
}

/** When something happened, as a time of day in the household's time zone. */
function useTimeOf() {
  const { timeZone } = usePlanSettings();
  return useMemo(() => {
    const format = new Intl.DateTimeFormat("en-CA", { hour: "numeric", minute: "2-digit", timeZone });
    return (at: number) => format.format(new Date(at)).replace(/\./g, "");
  }, [timeZone]);
}

const timeColumn = "tabular w-[64px] flex-none text-small text-slate max-sm:hidden";

/** One change, or several to the same thing with the last one's words. A big change has an icon and stronger text. */
function Row({ row: { entry, earlier }, onUndo }: { row: ActivityRow<Entry>; onUndo: (activityId: string) => void }) {
  const [open, setOpen] = useState(false);
  const timeOf = useTimeOf();
  const { timeZone } = usePlanSettings();
  const today = useToday();
  const big = bigChange(entry.action);
  const undoneDay = entry.undoneAt ? todayIn(timeZone, entry.undoneAt) : null;
  const undoneWhen =
    entry.undoneAt && undoneDay
      ? undoneDay === todayIn(timeZone, entry.at)
        ? timeOf(entry.undoneAt)
        : dayLabel(undoneDay, today)
      : "";
  // On a phone it's under the text, beside the time.
  const changes = (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen(!open)}
      className="relative cursor-default rounded-tab text-small whitespace-nowrap text-slate underline decoration-slate/50 underline-offset-2 outline-none after:absolute after:-inset-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-focus sm:after:hidden"
    >
      {earlier.length + 1} changes
    </button>
  );
  return (
    <li className={rowRule()}>
      <div className="group/entry flex min-h-[52px] items-center gap-x-2.5 py-2 hover:bg-raised/50 sm:min-h-7 sm:py-0.5">
        <span className={timeColumn}>{timeOf(entry.at)}</span>
        <span className="flex w-4 flex-none justify-center text-slate max-sm:hidden">
          {big && <BigIcon kind={big} />}
        </span>
        <div className="min-w-0 flex-1">
          <span className={cx(entry.undone ? "text-slate line-through decoration-slate/60" : big && "font-semibold")}>
            {entry.summary}
          </span>
          {earlier.length > 0 && <span className="ml-2 max-sm:hidden">{changes}</span>}
          <p className="tabular flex min-h-6 items-center gap-1.5 text-small text-slate sm:hidden">
            {big && <BigIcon kind={big} />}
            {timeOf(entry.at)}
            {earlier.length > 0 && <span className="ml-1.5">{changes}</span>}
          </p>
        </div>
        {!entry.mine && entry.actor && (
          <span
            title={entry.actor}
            className="grid size-6 flex-none place-items-center rounded-full bg-sage font-display text-small font-extrabold text-ink sm:size-5"
          >
            <span aria-hidden="true">{entry.actor.slice(0, 1)}</span>
            <span className="sr-only">by {entry.actor}</span>
          </span>
        )}
        {entry.undone ? (
          <span className="flex-none text-small text-slate">
            {entry.action === "undo" ? "Redone" : "Undone"} {undoneWhen}
          </span>
        ) : entry.canUndo ? (
          // With a mouse it waits for the row to be pointed at, so the column isn't a wall of buttons.
          <Button
            saves
            variant="quiet"
            size="small"
            aria-label={`Undo "${entry.summary}"`}
            onPress={() => onUndo(entry.id)}
            className="-mr-3.5 sm:-mr-2.5 sm:min-h-6! sm:py-0! pointer-fine:opacity-0 pointer-fine:group-focus-within/entry:opacity-100 pointer-fine:group-hover/entry:opacity-100"
          >
            Undo
          </Button>
        ) : null}
      </div>
      {open && (
        <ul aria-label="Earlier changes" className="pb-1.5 text-small text-slate">
          {earlier.map((e) => (
            <li key={e.id} className="flex min-h-7 items-center gap-x-2.5 sm:min-h-6">
              <span className="tabular w-[64px] flex-none">{timeOf(e.at)}</span>
              <span aria-hidden="true" className="w-4 flex-none max-sm:hidden" />
              <span className="min-w-0 flex-1">{e.summary}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

const icons: Record<BigChange, ReactNode> = {
  settle: <path d="M2 5.5h11M10 2.5l3 3-3 3M14 10.5H3M6 7.5l-3 3 3 3" />,
  import: <path d="M8 2v8M4.5 7L8 10.5 11.5 7M2.5 13.5h11" />,
  delete: <path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.7 6.5v4.5M9.3 6.5v4.5" />,
  bulk: <path d="M2 3.5h12M2 8h12M2 12.5h12" />,
};

/** The text beside it says what happened, so it's only for the eye. */
function BigIcon({ kind }: { kind: BigChange }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {icons[kind]}
    </svg>
  );
}
