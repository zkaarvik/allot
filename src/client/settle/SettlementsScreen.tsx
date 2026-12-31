/**
 * Every settlement between the two plans that's still in place, newest first (route /plans/$planId/settle/all,
 * product plan §6.4). Settle up shows only the latest and links here, so a long history loads only when asked for,
 * a page at a time.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useOld } from "../lib/oldFigures";
import { usePageTitle } from "../lib/pageTitle";
import { pageSearch, settlementsQuery, settleQuery, useSettleWrites } from "../lib/settle";
import { BackLink } from "../ui/BackLink";
import { cx } from "../ui/cx";
import { Dims } from "../ui/Dims";
import { keepFocus } from "../ui/focus";
import { ArrowLeft, ArrowRight } from "../ui/icons";
import { LoadingPanel } from "../ui/LoadingPanel";
import { Panel } from "../ui/Panel";
import { headingClass } from "../ui/StickyHeader";
import { SettlementList } from "./SettlementList";
import { planOf } from "./shares";

export function SettlementsScreen({ planId, page = 1 }: { planId: string; page?: number | undefined }) {
  usePageTitle("Settlements");
  return (
    <main ref={keepFocus} className="flex w-full flex-col gap-3">
      <BackLink to="/plans/$planId/settle" planId={planId}>
        Settle up
      </BackLink>
      <h1 className={headingClass}>Settlements</h1>
      <Settlements planId={planId} asked={page} />
    </main>
  );
}

function Settlements({ planId, asked }: { planId: string; asked: number }) {
  const settle = useQuery(settleQuery(planId));
  const options = settlementsQuery(planId, asked);
  const all = useQuery(options);
  const old = useOld(options.queryKey, all);
  const writes = useSettleWrites(planId);
  const error = all.error ?? settle.error;
  if (error) {
    return (
      <Panel>
        <p role="alert" className="text-slate">
          {error.message}
        </p>
      </Panel>
    );
  }
  if (!all.data || !settle.data) return <LoadingPanel className="h-[240px]" />;
  const { settlements, page, pages } = all.data;
  if (settlements.length === 0) {
    return (
      <Panel>
        <p className="text-slate">No settlements yet. Each tab you settle appears here.</p>
      </Panel>
    );
  }
  return (
    <>
      <Dims old={old}>
        <Panel className="pt-1.5 pb-1.5">
          <SettlementList
            settlements={settlements}
            v={settle.data}
            me={planOf(settle.data, planId)}
            writes={writes}
            full
            page={page}
          />
        </Panel>
      </Dims>
      {/* While another page loads, its number shows already, so the links go on from it. */}
      {pages > 1 && (
        <Pages planId={planId} page={all.isPlaceholderData ? Math.min(asked, pages) : page} pages={pages} />
      )}
    </>
  );
}

/** Which page is open, between the ways to the newer and older ones. */
function Pages({ planId, page, pages }: { planId: string; page: number; pages: number }) {
  const step =
    "inline-flex min-h-11 items-center gap-1 rounded-tab font-semibold outline-none focus-visible:outline-2 focus-visible:outline-focus sm:min-h-8";
  const to = (other: number) => ({
    to: "/plans/$planId/settle/all" as const,
    params: { planId },
    search: pageSearch(other),
  });
  return (
    <nav aria-label="Pages" className="grid grid-cols-[1fr_auto_1fr] items-center gap-x-2.5">
      {page > 1 && (
        <Link {...to(page - 1)} className={cx(step, "col-start-1 justify-self-start")}>
          <ArrowLeft />
          Newer
        </Link>
      )}
      <span className="tabular col-start-2 text-small text-slate">
        Page {page} of {pages}
      </span>
      {page < pages && (
        <Link {...to(page + 1)} className={cx(step, "col-start-3 justify-self-end")}>
          Older
          <ArrowRight />
        </Link>
      )}
    </nav>
  );
}
