/**
 * A settlement (route /plans/$planId/settle/$settlementId, product plan §6.4), opened by settling and from
 * Recently settled: its receipt, to send to the other person, then what it did in each plan.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { dayLabel } from "../../domain/dates";
import { todayIn } from "../../domain/months";
import { usePageTitle } from "../lib/pageTitle";
import { useCurrency, usePlanSettings } from "../lib/planSettings";
import { settlementQuery, settleQuery } from "../lib/settle";
import { useToday } from "../lib/thisMonth";
import { Panel } from "../ui/Panel";
import { headingClass } from "../ui/StickyHeader";
import { CategoryTable } from "./CategoryTable";
import { PlanLegs } from "./PlanLegs";
import { receiptOf } from "./receipt";
import { ReceiptImage } from "./ReceiptImage";
import { otherOf, owedText, planOf, sideOf, totalsFor } from "./shares";

export function ReceiptScreen({ planId, settlementId }: { planId: string; settlementId: string }) {
  usePageTitle("Receipt");
  return (
    <main className="flex w-full flex-col gap-3">
      <Link
        to="/plans/$planId/settle"
        params={{ planId }}
        className="inline-flex min-h-11 items-center gap-1 self-start rounded-tab font-semibold outline-none focus-visible:outline-2 focus-visible:outline-focus sm:min-h-8"
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4">
          <path
            d="M10 3 5 8l5 5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        Settle up
      </Link>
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
  if (!settlement.data || !settle.data) return <Panel aria-busy="true" className="h-[420px]" />;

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
