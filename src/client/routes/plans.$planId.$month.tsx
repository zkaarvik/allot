import { createFileRoute, notFound } from "@tanstack/react-router";
import { isMonth } from "../../domain/months";
import { usePageTitle } from "../lib/pageTitle";
import { PlanScreen } from "../plan/PlanScreen";

export const Route = createFileRoute("/plans/$planId/$month")({
  beforeLoad: ({ params }) => {
    if (!isMonth(params.month)) throw notFound();
  },
  component: function PlanMonth() {
    const { planId, month } = Route.useParams();
    return <PlanScreen planId={planId} month={month} />;
  },
  notFoundComponent: NoMonth,
});

function NoMonth() {
  usePageTitle("No month at this address");
  return (
    <main className="py-10">
      <h1 className="font-display text-hero font-bold">There's no month at this address</h1>
      <p className="mt-3 text-slate">A month in the address looks like 2026-12.</p>
    </main>
  );
}
