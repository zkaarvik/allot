/** The transactions behind a figure that differs from YNAB's: a table, or on a phone two lines for each, as in the register. */
import { useQuery } from "@tanstack/react-query";
import { dayLabel } from "../../domain/dates";
import type { Cents } from "../../domain/money";
import { type Month, monthLabel } from "../../domain/months";
import { useWide } from "../accounts/rows";
import { call } from "../lib/api";
import { planApi, planKeys } from "../lib/plan";
import { useToday } from "../lib/thisMonth";
import { Money } from "../ui/Money";

const ynab = planApi.import.ynab;

export function ReportLines({ planId, month, categoryId }: { planId: string; month: Month; categoryId?: string }) {
  const wide = useWide();
  const today = useToday();
  const lines = useQuery({
    queryKey: [...planKeys.all(planId), "import", "lines", month, categoryId ?? "waiting"] as const,
    queryFn: () =>
      call(
        ynab.report.transactions.$get({ param: { planId }, query: { month, ...(categoryId ? { categoryId } : {}) } }),
      ),
  });
  if (lines.isPending) return <p className="text-small text-slate">Loading the transactions…</p>;
  if (lines.isError) return <p className="text-small text-negative">{lines.error.message}</p>;
  if (lines.data.lines.length === 0)
    return <p className="text-small text-slate">No transactions in {monthLabel(month)}.</p>;
  return (
    <div className="rounded-control bg-raised px-3 py-1">
      {wide ? (
        <table className="w-full text-small">
          <thead className="sr-only">
            <tr>
              <th>Date</th>
              <th>Account</th>
              <th>Payee</th>
              <th>Category</th>
              <th>Amount</th>
            </tr>
          </thead>
          <tbody>
            {lines.data.lines.map((l) => (
              <tr key={l.id} className="border-t border-rule first:border-t-0">
                <td className="tabular py-1.5 pr-3 whitespace-nowrap text-slate">{dayLabel(l.date, today)}</td>
                <td className="max-w-[160px] truncate py-1.5 pr-3">{l.account}</td>
                <td className="max-w-[200px] truncate py-1.5 pr-3">{l.payee ?? l.memo ?? ""}</td>
                <td className="max-w-[160px] truncate py-1.5 pr-3 text-slate">{l.category ?? "Needs a category"}</td>
                <td className="py-1.5 text-right">
                  <Money amount={l.amount as Cents} tone="flow" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <ul className="text-small">
          {lines.data.lines.map((l) => (
            <li key={l.id} className="border-t border-rule py-1.5 first:border-t-0">
              <div className="flex items-baseline justify-between gap-x-2.5">
                <span className="min-w-0 truncate font-semibold">{l.payee ?? l.memo ?? "No payee"}</span>
                <Money amount={l.amount as Cents} tone="flow" className="flex-none font-semibold" />
              </div>
              <div className="flex items-baseline justify-between gap-x-2.5 text-slate">
                <span className="min-w-0 truncate">
                  {l.category ?? "Needs a category"}, {l.account}
                </span>
                <span className="tabular flex-none">{dayLabel(l.date, today)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {lines.data.more && <p className="py-1.5 text-small text-slate">The first 200 are listed.</p>}
    </div>
  );
}
