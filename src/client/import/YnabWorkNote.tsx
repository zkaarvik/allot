/** Above every screen but the import page: a plan being read or updated from YNAB, or what came of it. */
import { Link } from "@tanstack/react-router";
import { useKept } from "../lib/kept";
import { type SourceState, useSourceState } from "./useSource";
import { type UpdateState, useUpdateState } from "./useUpdate";
import { newsKey, useWatching } from "./work";

interface Note {
  text: string;
  link: string;
  busy?: boolean;
}

export function YnabWorkNote({ planId, onImportPage }: { planId: string; onImportPage: boolean }) {
  useWatching(planId, onImportPage);
  const source = useSourceState(planId);
  const update = useUpdateState(planId);
  const [news] = useKept(newsKey(planId), false);
  if (onImportPage) return null;
  const note = underWay(source, update) ?? (news ? newsOf(source, update) : null);
  return (
    <div role="status">
      {note && (
        <p className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control bg-chalk px-3 py-2">
          {note.busy && (
            <span
              aria-hidden="true"
              className="size-4 flex-none animate-spin rounded-full border-2 border-well border-t-ink"
            />
          )}
          <span>{note.text}</span>
          <Link to="/plans/$planId/import" params={{ planId }} className="font-semibold underline">
            {note.link}
          </Link>
        </p>
      )}
    </div>
  );
}

function underWay(source: SourceState, update: UpdateState): Note | null {
  if (update.status === "running") return { text: "Updating from YNAB.", link: "See how it's going", busy: true };
  if (source.at === "read" && !source.problem)
    return { text: `Reading ${source.from.name} from YNAB.`, link: "See how it's going", busy: true };
  return null;
}

function newsOf(source: SourceState, update: UpdateState): Note | null {
  if (update.status === "failed") return { text: "The update from YNAB didn't finish.", link: "See why" };
  if (update.status === "ended" && update.result.status !== "done")
    return { text: "The update from YNAB needs something from you.", link: "Open it" };
  if (source.at === "review") return { text: `${source.read.plan.name} is ready to look over.`, link: "Look it over" };
  if (source.at === "connect" ? source.problem : source.at === "read")
    return { text: "Allot couldn't read your plan from YNAB.", link: "See why" };
  return null;
}
