/**
 * The check against YNAB (technical design §10.5, product plan §5.9): each difference between Allot's
 * figures and YNAB's, with both values and the transactions behind it.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { dayLabel } from "../../domain/dates";
import { type Cents, cents } from "../../domain/money";
import { type Month, monthLabel, todayIn } from "../../domain/months";
import { usePageTitle } from "../lib/pageTitle";
import { usePlanSettings } from "../lib/planSettings";
import type { Difference } from "../../domain/ynab/verify";
import { ApiError, call } from "../lib/api";
import { planApi, planKeys } from "../lib/plan";
import { meQuery } from "../lib/queries";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { SettingsHeader } from "../ui/SettingsHeader";
import { cx } from "../ui/cx";
import { Tick } from "../ui/Tick";
import { Money } from "../ui/Money";
import { Panel, rowRule } from "../ui/Panel";
import { ImportSteps } from "./ImportSteps";
import { type Report, reportQuery } from "./report";
import { importStatusQuery } from "./upload";
import { count, number } from "./words";

const ynab = planApi.import.ynab;

/** Differences listed at most; past this many, the cause needs fixing before anyone reads them all. */
const SHOWN = 200;

const dateOf = (at: number, today: string, timeZone: string) => dayLabel(todayIn(timeZone, at), today);

export function ReportScreen({ planId }: { planId: string }) {
  usePageTitle("Check against YNAB");
  const report = useQuery({ ...reportQuery(planId), retry: false });
  const planName = useQuery(meQuery).data?.plans.find((p) => p.id === planId)?.name ?? "Your plan";
  // Known before the check, which takes a moment: the plan is ready whatever it says.
  const last = useQuery(importStatusQuery(planId)).data?.import;
  const justImported = last != null && isJustImported(last);

  return (
    <div className="flex w-full max-w-[860px] flex-col gap-4">
      {justImported ? (
        <>
          <SettingsHeader
            title="Your plan is ready"
            about={
              <p>
                {planName} has your accounts, categories and history from {last.ynabPlanName}.
              </p>
            }
          />
          <ImportSteps at="finished" />
          <NextSteps planId={planId} />
        </>
      ) : (
        <SettingsHeader
          title="Check against YNAB"
          about={<p>Allot's figures compared with YNAB's, as of the last update.</p>}
        />
      )}
      {report.isPending ? (
        <Panel aria-busy="true" className="min-h-[200px] py-4">
          <p role="status">Comparing Allot's figures with YNAB's, month by month.</p>
        </Panel>
      ) : report.isError ? (
        <Panel className="flex flex-col items-start gap-3">
          {report.error instanceof ApiError && report.error.code === "import_not_found" ? (
            <>
              <p>This plan has no YNAB import to check.</p>
              <ImportLink planId={planId} />
            </>
          ) : (
            <>
              <p className="text-negative">{report.error.message}</p>
              <Button onPress={() => void report.refetch()}>Try again</Button>
            </>
          )}
        </Panel>
      ) : (
        <Loaded planId={planId} data={report.data} justImported={justImported} />
      )}
    </div>
  );
}

function ImportLink({ planId, children = "Import from YNAB" }: { planId: string; children?: string }) {
  return (
    <Link
      to="/plans/$planId/import"
      params={{ planId }}
      className="inline-flex min-h-11 items-center rounded-control bg-raised px-4 py-2.5 font-semibold text-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
    >
      {children}
    </Link>
  );
}

const OpenPlan = ({ planId }: { planId: string }) => (
  <Link
    to="/plans/$planId"
    params={{ planId }}
    className="inline-flex min-h-11 items-center self-start rounded-control bg-ink px-4 py-2.5 font-bold text-on-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
  >
    Open the plan
  </Link>
);

/** Imported, and not updated from YNAB since. */
const isJustImported = (last: Pick<Report["status"], "acceptedAt" | "ynabPlanId" | "updatedAt" | "importedAt">) =>
  last.acceptedAt === null && last.ynabPlanId !== null && last.updatedAt === last.importedAt;

function NextSteps({ planId }: { planId: string }) {
  return (
    <Panel aria-label="What happens next" className="flex flex-col gap-3 py-4">
      <OpenPlan planId={planId} />
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          Keep budgeting in YNAB for as long as you like. <strong>Update from YNAB</strong>, at the top of the plan,
          brings in what's new and keeps your changes in Allot.
        </li>
        <li>
          When you're ready to leave YNAB, choose <strong>Stop following YNAB</strong> there. Then you can link your
          banks.
        </li>
      </ul>
    </Panel>
  );
}

function Loaded({ planId, data, justImported }: { planId: string; data: Report; justImported: boolean }) {
  const today = useToday();
  const { timeZone } = usePlanSettings();
  const { status, report, keys, names, open } = data;
  const { differences } = report;
  const explained = differences.length - open.length;
  // A few differences are ordinary. Too many to list means the import itself needs another look.
  const wentWrong = differences.length > SHOWN;

  // An import from before Allot could follow YNAB has no plan to read again (technical design §10.6).
  const following = status.acceptedAt === null && status.ynabPlanId !== null;
  const listed = <Differences planId={planId} differences={differences} keys={keys} names={names} />;
  return (
    <>
      <Panel className="flex flex-col gap-2 py-4">
        <p className="text-slate">
          From the YNAB plan {status.ynabPlanName}, updated {dateOf(status.updatedAt, today, timeZone)}.
        </p>
        <p className="flex items-center gap-2.5 font-display text-title font-bold">
          <span
            aria-hidden="true"
            className={cx(
              "grid size-7 flex-none place-items-center rounded-full",
              open.length === 0
                ? "bg-sage-deep text-ink"
                : wentWrong
                  ? "bg-brick text-on-brick"
                  : "bg-needs text-needs-text",
            )}
          >
            {open.length === 0 ? (
              <Tick className="size-4" />
            ) : (
              <span className="text-small">{open.length > 99 ? "99+" : open.length}</span>
            )}
          </span>
          {open.length === 0
            ? explained === 0
              ? "Every figure matches YNAB"
              : `Every figure matches YNAB, apart from ${explained === 1 ? "1 expected difference" : `${number(explained)} expected differences`}`
            : `${number(open.length)} ${open.length === 1 ? "figure differs" : "figures differ"} from YNAB`}
        </p>
        <p className="text-small text-slate">
          Checked {count(report.checked.accounts, "account balance")},{" "}
          {count(report.checked.categoryMonths, "category month")} and {count(report.checked.months, "month")} of
          Waiting for a job.
          {report.monthsNotChecked.length > 0 &&
            ` ${report.monthsNotChecked.map((m) => monthLabel(m)).join(", ")} ${report.monthsNotChecked.length === 1 ? "isn't checked, because it hasn't" : "aren't checked, because they haven't"} started yet.`}
        </p>
        {open.length > 0 && following && !wentWrong && (
          <p>
            You can use the plan as it is. A figure differs when something was changed in Allot, or when Allot worked it
            out differently from YNAB.
          </p>
        )}
      </Panel>

      {status.acceptedAt !== null && (
        <p className="text-slate">
          {status.acceptedBy ?? "Someone"} stopped following YNAB on {dateOf(status.acceptedAt, today, timeZone)}. The
          figures include changes made in Allot since then.
        </p>
      )}
      {!justImported && (
        <div className="flex flex-wrap gap-2">
          <OpenPlan planId={planId} />
          {status.acceptedAt === null && <ImportLink planId={planId}>Update from YNAB</ImportLink>}
        </div>
      )}

      {differences.length > 0 &&
        (justImported && !wentWrong ? (
          <details>
            <summary className="cursor-default font-semibold">See what differs</summary>
            <div className="mt-3 flex flex-col gap-4">{listed}</div>
          </details>
        ) : (
          listed
        ))}
    </>
  );
}

const FIELD = {
  balance: "Balance",
  cleared: "Cleared balance",
  assigned: "Assigned",
  activity: "Spent and received",
  available: "Available",
} as const;

function Differences({
  planId,
  differences,
  keys,
  names,
}: {
  planId: string;
  differences: Difference[];
  keys: string[];
  names: Report["names"];
}) {
  const shown = differences.slice(0, SHOWN);
  const groups = [
    { title: "Accounts", kind: "account" },
    { title: "Categories", kind: "category" },
    { title: "Waiting for a job", kind: "waiting" },
  ] as const;
  return (
    <>
      {groups.map((group) => {
        const rows = shown.flatMap((d, i) => (d.kind === group.kind ? [{ d, key: keys[i] as string }] : []));
        if (rows.length === 0) return null;
        return (
          <Panel key={group.kind} aria-labelledby={`differences-${group.kind}`} className="py-4">
            <h2 id={`differences-${group.kind}`} className="font-display text-title font-bold">
              {group.title}
            </h2>
            <ul className="mt-1">
              {rows.map(({ d, key }) => (
                <DifferenceRow key={key} planId={planId} difference={d} names={names} />
              ))}
            </ul>
          </Panel>
        );
      })}
      {differences.length > SHOWN && (
        <Panel>
          <p className="text-slate">
            {number(differences.length - SHOWN)} more differences aren't listed. This many differences usually means the
            import went wrong. Try importing again.
          </p>
        </Panel>
      )}
    </>
  );
}

function DifferenceRow({
  planId,
  difference: d,
  names,
}: {
  planId: string;
  difference: Difference;
  names: Report["names"];
}) {
  const [showing, setShowing] = useState(false);
  const title =
    d.kind === "account"
      ? `${names.accounts[d.accountId] ?? "An account"}: ${FIELD[d.field].toLowerCase()}`
      : d.kind === "category"
        ? `${names.categories[d.categoryId] ?? "A category"} in ${monthLabel(d.month)}: ${FIELD[d.field].toLowerCase()}`
        : `${monthLabel(d.month)}: Waiting for a job, plus spending that needs a category`;
  const explained = d.kind === "waiting" && d.explained !== null;
  return (
    <li className={cx("flex flex-col gap-2 py-3", rowRule())}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="font-semibold">{title}</span>
        <span className="flex flex-wrap gap-x-4 text-small">
          <span>
            <span className="text-slate">Allot </span>
            <Money amount={d.ours} tone="balance" />
          </span>
          <span>
            <span className="text-slate">YNAB </span>
            <Money amount={d.ynab} tone="balance" />
          </span>
          <span className="font-semibold">
            <span className="font-normal text-slate">Difference </span>
            <Money amount={cents(d.ours - d.ynab)} />
          </span>
        </span>
      </div>
      {explained && (
        <p className="text-small text-slate">
          Expected: a card was in credit this month or the month before, and YNAB counts a card's credit its own way.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {d.kind === "account" ? (
          <Link
            to="/plans/$planId/accounts/$accountId"
            params={{ planId, accountId: d.accountId }}
            className="inline-flex min-h-9 items-center rounded-control px-3.5 py-1.5 text-[0.875rem] font-semibold text-ink outline-none hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-focus"
          >
            Open the account
          </Link>
        ) : (
          <Button variant="quiet" size="small" aria-expanded={showing} onPress={() => setShowing((v) => !v)}>
            {showing ? "Hide the transactions" : "Show the transactions"}
          </Button>
        )}
      </div>
      {showing && d.kind !== "account" && (
        <Lines planId={planId} month={d.month} categoryId={d.kind === "category" ? d.categoryId : undefined} />
      )}
    </li>
  );
}

function Lines({ planId, month, categoryId }: { planId: string; month: Month; categoryId?: string }) {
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
      {lines.data.more && <p className="py-1.5 text-small text-slate">The first 200 are listed.</p>}
    </div>
  );
}
