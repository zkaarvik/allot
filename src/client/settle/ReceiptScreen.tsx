/**
 * A settlement (route /plans/$planId/settle/$settlementId, product plan §6.4), opened by settling from
 * Recently settled and from the list of every settlement: its receipt, to send to the other person, then what it did in each plan.
 */
import { useQuery } from "@tanstack/react-query";
import { dayLabel } from "../../domain/dates";
import { todayIn } from "../../domain/months";
import { usePageTitle } from "../lib/pageTitle";
import { useCurrency, usePlanSettings } from "../lib/planSettings";
import { settlementQuery, settleQuery } from "../lib/settle";
import { useToday } from "../lib/thisMonth";
import { LoadingPanel } from "../ui/LoadingPanel";
import { Panel } from "../ui/Panel";
import { headingClass } from "../ui/StickyHeader";
import { BackLink } from "../ui/BackLink";
import { CategoryTable } from "./CategoryTable";
import { PlanLegs } from "./PlanLegs";
import { receiptOf } from "./receipt";
import { ReceiptImage } from "./ReceiptImage";
import { otherOf, owedText, planOf, sideOf, totalsFor } from "./shares";

export function ReceiptScreen({
  planId,
  settlementId,
  from,
  page,
}: {
  planId: string;
  settlementId: string;
  /** "all" when it was opened from the list of every settlement. */
  from?: "all" | undefined;
  /** Which page of that list, when it isn't the first. */
  page?: number | undefined;
}) {
  usePageTitle("Receipt");
  return (
    <main className="flex w-full flex-col gap-3">
      {from === "all" ? (
        <BackLink to="/plans/$planId/settle/all" planId={planId} page={page}>
          Settlements
        </BackLink>
      ) : (
        <BackLink to="/plans/$planId/settle" planId={planId}>
          Settle up
        </BackLink>
      )}
      <Settlement planId={planId} settlementId={settlementId} />
    </main>
  );
}

function Settlement({ planId, settlementId }: { planId: string; settlementId: string }) {
  const currency = useCurrency();
  const { timeZone } = usePlanSettings();
  const today = useToday();
  const settle = useQuery(settleQuery(planId));
  const settlement = useQuery(settlementQuery(planId, settlementId));
  const error = settlement.error ?? settle.error;
  if (error) {
    return (
      <Panel>
        <h1 className={headingClass}>Receipt</h1>
        <p role="alert" className="mt-2 text-slate">
          {error.message}
        </p>
      </Panel>
    );
  }
  if (!settlement.data || !settle.data) return <LoadingPanel className="h-[420px]" />;

  const v = settle.data;
  const { tabName, settledAt, legs } = settlement.data;
  const result = settlement.data.result;
  const me = planOf(v, planId);
  const other = otherOf(v, planId);
  const totals = totalsFor(result, sideOf(v, planId));
  const sharedName = new Map(v.sharedCategories.map((c) => [c.id, c.name]));
  const date = todayIn(timeZone, settledAt);
  const receipt = receiptOf({
    tabName,
    date,
    spending: settlement.data.spending,
    result,
    personA: v.planA.personName,
    personB: v.planB.personName,
    sharedName,
    currency,
  });
  return (
    <>
      <div>
        <h1 className={headingClass}>{owedText(other.personName, totals.owedToMe, currency)}</h1>
        <p className="text-small text-slate">
          {tabName}, settled {dayLabel(date, today)}
        </p>
      </div>
      <div className="flex flex-col gap-[18px] 2xl:flex-row 2xl:items-start">
        <div className="flex-none 2xl:w-[400px]">
          <ReceiptImage receipt={receipt} />
        </div>
        <Panel aria-label="What was settled" className="flex min-w-0 flex-col gap-4 2xl:flex-1">
          <CategoryTable totals={totals} otherName={other.personName} sharedName={sharedName} />
          <PlanLegs legs={legs} planId={me.id} empty={() => "Nothing moved."} />
        </Panel>
      </div>
    </>
  );
}
