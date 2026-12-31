import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo } from "react";
import { ulid } from "ulid";
import type { AccountKind } from "../../db/schema";
import { monthLabel, monthOf } from "../../domain/months";
import { daysToWrite, finishBody, uploadRequests } from "../../domain/ynab/batches";
import { kindIsUnsure, mapYnabPlan, type MappedPlan, suggestedKind } from "../../domain/ynab/map";
import { call } from "../lib/api";
import { errorMessage } from "../lib/errorMessage";
import { planApi, planKeys } from "../lib/plan";
import { useCurrency } from "../lib/planSettings";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { cx } from "../ui/cx";
import { Panel } from "../ui/Panel";
import { Problem } from "../ui/Problem";
import { CurrencyFix } from "./CurrencyFix";
import { IMPORT_LIMIT_ABOUT, IMPORT_LIMIT_LABEL, useImportLimit } from "./importLimit";
import { Issues, Kinds, StepTitle } from "./parts";
import type { ReadPlan } from "./readPlan";
import type { SavedUpload } from "./savedUpload";
import type { Choices } from "./useSource";
import { count, list, number } from "./words";

const ownDataQuery = (planId: string) => ({
  queryKey: [...planKeys.all(planId), "import", "own-data"] as const,
  queryFn: () => call(planApi.import.ynab["own-data"].$get({ param: { planId } })),
});

/** Looking a plan over: what comes across, anything Allot has to ask about, and the button that imports it. */
export function Review({
  planId,
  planName,
  read: { plan: ynab, serverKnowledge },
  allowance,
  last,
  choices: { kinds, replace },
  onChoices,
  onBack,
  problem,
  onImport,
}: {
  planId: string;
  planName: string;
  read: ReadPlan;
  /** Rows written today, and the day's limit: null when it's turned off. */
  allowance: { used: number; limit: number | null };
  /** The import this one would replace, with everything done in Allot since. */
  last: { acceptedAt: number | null } | null;
  choices: Choices;
  onChoices: (change: (choices: Choices) => Choices) => void;
  onBack: () => void;
  /** Why the import couldn't start. */
  problem: unknown;
  onImport: (upload: SavedUpload, currency: string, replaceOwnData: boolean) => void;
}) {
  const currency = useCurrency();
  const today = useToday();
  const result = useMemo(() => mapYnabPlan(ynab, { planId, kinds, currency }), [ynab, planId, kinds, currency]);
  const plan = result.ok ? result.plan : null;
  const requests = useMemo(() => (plan ? uploadRequests(plan, monthOf(today)) : []), [plan, today]);
  const limitedDays = daysToWrite(
    requests.reduce((n, r) => n + r.writes, 0),
    allowance.used,
  );
  const days = allowance.limit === null ? 1 : limitedDays;
  const limit = useImportLimit(planId);

  const ownData = useQuery(ownDataQuery(planId));
  const own = ownData.data;
  const ownItems = own
    ? [
        own.accounts > 0 && count(own.accounts, "account"),
        own.categories > 0 && count(own.categories, "category", "categories"),
        own.transactions > 0 && count(own.transactions, "transaction"),
        own.payees > 0 && count(own.payees, "payee"),
        own.scheduled > 0 && count(own.scheduled, "scheduled transaction"),
      ].filter((x): x is string => Boolean(x))
    : [];
  // What came from YNAB may have been changed in Allot since, which the counts leave out.
  const asks = last !== null || ownItems.length > 0;

  const accounts = ynab.accounts
    .filter((a) => !a.deleted)
    .sort((a, b) => Number(b.on_budget) - Number(a.on_budget) || Number(a.closed) - Number(b.closed));
  const unsure = accounts.filter(kindIsUnsure);
  const sure = accounts.filter((a) => !kindIsUnsure(a));
  const kindList = {
    suggested: Object.fromEntries(accounts.map((a) => [a.id, suggestedKind(a)])),
    kinds,
    onChange: (ynabId: string, kind: AccountKind) =>
      onChoices((c) => ({ ...c, kinds: { ...c.kinds, [ynabId]: kind } })),
  };
  const c = plan?.counts;
  return (
    <Panel aria-labelledby="review-step" className="flex flex-col gap-4 py-4">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <StepTitle id="review-step">Import {ynab.name}?</StepTitle>
          <Button variant="quiet" size="small" onPress={onBack}>
            Choose another YNAB plan
          </Button>
        </div>
        {c && (
          <p>
            {list([
              count(c.transactions, "transaction"),
              count(c.budgetAccounts + c.trackingAccounts, "account"),
              count(c.categories, "category", "categories"),
            ])}
            {c.firstMonth &&
              c.lastMonth &&
              (c.firstMonth === c.lastMonth
                ? `, in ${monthLabel(c.firstMonth)}`
                : `, from ${monthLabel(c.firstMonth)} to ${monthLabel(c.lastMonth)}`)}
            .
          </p>
        )}
      </div>

      {!result.ok && <Issues title="Fix these before importing" issues={result.errors} tone="error" />}
      {!result.ok && result.errors.some((e) => e.code === "currency") && (
        <CurrencyFix planId={planId} planName={planName} currency={ynab.currency_format.iso_code.toUpperCase()} />
      )}

      {unsure.length > 0 && (
        <section aria-labelledby="unsure-kinds">
          <h3 id="unsure-kinds" className="font-display text-subtitle font-bold">
            {unsure.length === 1 ? "What type is this account?" : "What types are these accounts?"}
          </h3>
          <p className="text-small text-slate">
            YNAB doesn't say exactly, so{" "}
            {unsure.length === 1
              ? "this is a guess. Change it if it's wrong."
              : "these are guesses. Change any that are wrong."}
          </p>
          <Kinds accounts={unsure} {...kindList} />
        </section>
      )}

      {plan && asks && (
        <div className="flex flex-col gap-3 rounded-control bg-needs px-4 py-3 text-needs-text">
          {last ? (
            <>
              <p>
                Importing again removes every change made in {planName} since the last import: amounts assigned, edits
                to transactions, monthly targets, remembered payee names and notes. An import can't be undone.
              </p>
              {ownItems.length > 0 && <p>Also removed, because YNAB doesn't have them: {list(ownItems)}.</p>}
              {last.acceptedAt !== null && <p>Accounts linked to a bank have to be linked again.</p>}
            </>
          ) : (
            <p>
              {planName} already has {list(ownItems)} that didn't come from YNAB. Importing removes them, with the
              plan's monthly history and notes.
            </p>
          )}
          <Checkbox isSelected={replace} onChange={(on) => onChoices((c) => ({ ...c, replace: on }))}>
            Replace everything in {planName}
          </Checkbox>
        </div>
      )}

      {plan && (
        <div className="flex flex-col items-start gap-3">
          <div>
            <p className="font-semibold">
              {days === 1 ? "Takes a few minutes." : `Takes about ${days} days, a few minutes each.`}
            </p>
            <p>
              {days > 1 &&
                "Cloudflare's free plan limits how much can be saved in a day, so the import waits and carries on the next. "}
              You can't use {planName} until it finishes. If you leave this page, it waits until you come back in this
              browser.
            </p>
          </div>
          {limitedDays > 1 && (
            <Checkbox
              isSelected={allowance.limit !== null}
              isDisabled={limit.isPending}
              onChange={(on) => limit.mutate(on)}
              description={IMPORT_LIMIT_ABOUT}
            >
              {IMPORT_LIMIT_LABEL}
            </Checkbox>
          )}
          <Problem message={limit.isError ? errorMessage(limit.error) : null} />
          <Problem message={problem ? errorMessage(problem) : null} />
          <Button
            saves
            variant="primary"
            isDisabled={ownData.isPending || (asks && !replace)}
            onPress={() =>
              onImport(
                {
                  uploadId: ulid(),
                  ynabPlanName: ynab.name,
                  ynabPlanId: ynab.id,
                  requests,
                  finish: finishBody(plan, serverKnowledge),
                },
                currency,
                replace,
              )
            }
          >
            Import {count(plan.counts.transactions, "transaction")}
          </Button>
        </div>
      )}

      <details>
        <summary className="cursor-default font-semibold">
          Details{result.warnings.length > 0 && `: ${count(result.warnings.length, "thing")} left out or changed`}
        </summary>
        <div className="mt-2 flex flex-col gap-4">
          {c && <Facts counts={c} />}
          {result.warnings.length > 0 && <Issues title="Left out or changed" issues={result.warnings} tone="warning" />}
          {sure.length > 0 && (
            <section aria-labelledby="sure-kinds">
              <h3 id="sure-kinds" className="font-display text-subtitle font-bold">
                {unsure.length > 0 ? "Other account types" : "Account types"}
              </h3>
              <Kinds accounts={sure} {...kindList} />
            </section>
          )}
        </div>
      </details>
    </Panel>
  );
}

function Facts({ counts: c }: { counts: MappedPlan["counts"] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
      <Fact term="Budget accounts">{number(c.budgetAccounts)}</Fact>
      <Fact term="Tracking accounts">{number(c.trackingAccounts)}</Fact>
      <Fact term="Closed accounts">{number(c.closedAccounts)}</Fact>
      <Fact term="Categories">
        {number(c.categories)} in {count(c.groups, "group")}
        {c.hiddenCategories > 0 && ` (${number(c.hiddenCategories)} hidden)`}
      </Fact>
      <Fact term="Transfers and splits">
        {count(c.transfers, "transfer")}, {count(c.splits, "split")}
      </Fact>
      <Fact term="To approve">{count(c.toApprove, "transaction")}</Fact>
      <Fact term="Assigned amounts">{number(c.assignments)}</Fact>
      <Fact term="Payees">{number(c.payees)}</Fact>
      <Fact term="Scheduled transactions">{number(c.scheduled)}</Fact>
    </dl>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className={cx("flex items-baseline justify-between gap-4 py-2", "border-t border-rule")}>
      <dt className="text-slate">{term}</dt>
      <dd className="tabular text-right font-semibold">{children}</dd>
    </div>
  );
}
