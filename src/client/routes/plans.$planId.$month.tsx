import { createFileRoute, notFound } from "@tanstack/react-router";
import { isMonth } from "../../domain/months";
import { NoPage } from "../NoPage";
import { PlanScreen } from "../plan/PlanScreen";

export const Route = createFileRoute("/plans/$planId/$month")({
  beforeLoad: ({ params }) => {
    // Every address in a plan that no other route has comes here, not only a mistyped month.
    if (!isMonth(params.month)) throw notFound();
  },
  component: function PlanMonth() {
    const { planId, month } = Route.useParams();
    return <PlanScreen planId={planId} month={month} />;
  },
  notFoundComponent: NoPage,
});
