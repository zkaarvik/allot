/** What the import and update screens share: problems in YNAB's plan, and account types. */
import { type ReactNode, useEffect, useRef } from "react";
import type { AccountKind } from "../../db/schema";
import type { ImportIssue } from "../../domain/ynab/map";
import type { YnabPlan } from "../../domain/ynab/schema";
import { accountKindOptions, KindSelect } from "../accounts/KindSelect";
import { cx } from "../ui/cx";
import { errorMessage } from "../lib/errorMessage";
import { rowRule } from "../ui/Panel";
import { Problem } from "../ui/Problem";
import { Unreadable } from "./readPlan";
import { number } from "./words";

/** A step's heading. The button that led here is gone, so the keyboard and screen readers carry on from this. */
export function StepTitle({ id, children }: { id: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus();
  }, []);
  return (
    <h2 ref={heading} id={id} tabIndex={-1} className="font-display text-title font-bold outline-none">
      {children}
    </h2>
  );
}

/** Why a plan couldn't be read, with where a file or answer isn't what Allot expects, for whoever looks into it. */
export function ReadProblem({ error }: { error: unknown }) {
  return (
    <div>
      <Problem message={errorMessage(error)} />
      {error instanceof Unreadable && (
        <details className="mt-2">
          <summary className="cursor-default font-semibold">Technical details</summary>
          <ul className="mt-1 list-disc pl-5 text-small text-slate">
            {error.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export function Issues({ title, issues, tone }: { title: string; issues: ImportIssue[]; tone: "error" | "warning" }) {
  return (
    <section aria-label={title}>
      <h3 className={cx("font-display text-subtitle font-bold", tone === "error" && "text-negative")}>{title}</h3>
      <ul className="mt-1">
        {issues.map((issue) => (
          <li key={issue.code} className={cx("py-2", rowRule())}>
            <p className={tone === "error" ? "text-negative" : undefined}>
              {issue.message}
              {/* Something about the whole plan, such as its currency, has no rows to count. */}
              {issue.examples.length > 0 && (
                <span className="tabular text-small text-slate"> ({number(issue.count)})</span>
              )}
            </p>
            {issue.examples.length > 0 && (
              <p className="text-small text-slate">For example: {issue.examples.join("; ")}</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Kinds({
  accounts,
  suggested,
  kinds,
  onChange,
}: {
  accounts: YnabPlan["accounts"];
  /** The mapping's own guesses, by YNAB ID. */
  suggested: Record<string, AccountKind>;
  kinds: Record<string, AccountKind>;
  onChange: (ynabId: string, kind: AccountKind) => void;
}) {
  // Loans and mortgages can't be budget accounts yet; a card can't be a tracking account.
  const budgetKinds = accountKindOptions.filter((k) => k.id !== "loan" && k.id !== "mortgage");
  const trackingKinds = accountKindOptions.filter((k) => k.id !== "credit_card");
  return (
    <ul>
      {accounts.map((a) => (
        <li key={a.id} className={cx("flex flex-wrap items-center gap-x-4 gap-y-2 py-2", rowRule())}>
          <span className="min-w-0 flex-1">
            <span className={cx("font-semibold", a.closed && "text-slate")}>{a.name}</span>
            <span className="ml-2 text-small text-slate">
              {a.on_budget ? "Budget" : "Tracking"}
              {a.closed && ", closed"}
            </span>
          </span>
          <KindSelect
            label={`Type of ${a.name}`}
            hideLabel
            value={kinds[a.id] ?? suggested[a.id] ?? "chequing"}
            onChange={(kind) => onChange(a.id, kind)}
            options={a.on_budget ? budgetKinds : trackingKinds}
            className="w-full sm:w-[260px]"
          />
        </li>
      ))}
    </ul>
  );
}
