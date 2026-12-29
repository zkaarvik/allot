/**
 * Every settlement between the two plans that's still in place, newest first (route /plans/$planId/settle/all,
 * product plan §6.4). Settle up shows only the latest and links here, so a long history loads only when asked for.
 */
import { useQuery } from "@tanstack/react-query";
import { usePageTitle } from "../lib/pageTitle";
import { settlementsQuery, settleQuery, useSettleWrites } from "../lib/settle";
import { BackLink } from "../ui/BackLink";
import { keepFocus } from "../ui/focus";
import { Panel } from "../ui/Panel";
import { headingClass } from "../ui/StickyHeader";
import { SettlementList } from "./SettlementList";
import { planOf } from "./shares";

export function SettlementsScreen({ planId }: { planId: string }) {
  usePageTitle("Settlements");
  return (
    <main ref={keepFocus} className="flex w-full flex-col gap-3">
      <BackLink to="/plans/$planId/settle" planId={planId}>
        Settle up
      </BackLink>
      <h1 className={headingClass}>Settlements</h1>
      <Settlements planId={planId} />
    </main>
  );
}

function Settlements({ planId }: { planId: string }) {
  const settle = useQuery(settleQuery(planId));
  const all = useQuery(settlementsQuery(planId));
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
  if (!all.data || !settle.data) return <Panel aria-busy="true" className="h-[240px]" />;
  const { settlements } = all.data;
  if (settlements.length === 0) {
    return (
      <Panel>
        <p className="text-slate">No settlements yet. Each tab you settle appears here.</p>
      </Panel>
    );
  }
  return (
    <Panel className="pt-1.5 pb-1.5">
      <SettlementList settlements={settlements} v={settle.data} me={planOf(settle.data, planId)} writes={writes} full />
    </Panel>
  );
}
