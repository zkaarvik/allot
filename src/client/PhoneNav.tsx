/**
 * Getting around on a phone (product plan §9): a one-row header that says where you are, with the plan
 * menu, and the daily sections in a bar at the bottom, in reach of a thumb, around the coin that adds a transaction. Wider screens have the header in the plan's route.
 */
import { usePrefetchQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import type { Month } from "../domain/months";
import { useWide } from "./accounts/rows";
import { TransactionDialog } from "./accounts/TransactionDialog";
import { newDraft, type TransactionDraft } from "./accounts/transactionForm";
import { useReadOnly } from "./lib/connection";
import { lastAccount, startingAccount } from "./lib/lastAccount";
import { lastAccountsLink, lastMonthLink, lastReportLink } from "./lib/lastPlace";
import { payeesQuery } from "./lib/payees";
import { accountsQuery } from "./lib/plan";
import { categoriesQuery } from "./lib/register";
import { useToday } from "./lib/thisMonth";
import { type Plan, PlanMenu } from "./PlanMenu";
import { MonthNav } from "./plan/MonthNav";
import { cx } from "./ui/cx";
import { CountBadge } from "./ui/CountBadge";
import { Logo } from "./ui/Logo";
import { ActionItem } from "./ui/Menu";
import { SectionIcon, type SectionIconName } from "./ui/SectionIcon";

/** What the left of a phone's header has: the month on the plan, the way back from an account or a page of Settings, or the open section's name. */
export type PhonePlace = { month: Month } | { back: "accounts" | "settings" } | { name: string };

export function PhoneHeader({ planId, plans, place }: { planId: string; plans: Plan[]; place: PhonePlace }) {
  const navigate = useNavigate();
  const wide = useWide();
  if (wide) return null;

  return (
    <header className="mb-3 flex items-center justify-between gap-3">
      {"month" in place ? (
        <MonthNav planId={planId} month={place.month} />
      ) : "back" in place ? (
        <Link
          to={place.back === "accounts" ? "/plans/$planId/accounts" : "/plans/$planId/settings"}
          params={{ planId }}
          className="-ml-1.5 flex min-h-11 items-center gap-1 rounded-tab pr-3 pl-1 text-[1.0625rem] font-semibold outline-none focus-visible:outline-2 focus-visible:outline-focus active:bg-nav"
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" className="size-5">
            <path
              d="M10 3 5 8l5 5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {place.back === "accounts" ? "Accounts" : "Settings"}
        </Link>
      ) : (
        <span className="flex min-h-11 flex-none items-center gap-2.5">
          <span className="max-[22.5rem]:hidden">
            <Logo short />
          </span>
          {/* Each screen has its own heading for screen readers. */}
          <span aria-hidden="true" className="font-display text-[1.625rem] leading-none font-bold">
            {place.name}
          </span>
        </span>
      )}
      <PlanMenu
        planId={planId}
        plans={plans}
        label="Plans and more"
        short={"month" in place}
        className={cx("max-w-[55%]", "name" in place ? "min-w-0" : "flex-none")}
      >
        <ActionItem onAction={() => void navigate({ to: "/plans/$planId/activity", params: { planId } })}>
          Activity
        </ActionItem>
        <ActionItem onAction={() => void navigate({ to: "/plans/$planId/connections", params: { planId } })}>
          Bank links
        </ActionItem>
        <ActionItem onAction={() => void navigate({ to: "/plans/$planId/settings", params: { planId } })}>
          Settings
        </ActionItem>
      </PlanMenu>
    </header>
  );
}

interface PhoneTabsProps {
  planId: string;
  on: "accounts" | "plan" | "activity" | "settle" | "reports" | null;
  /** The account that's open, which a new transaction starts in. */
  accountId: string | undefined;
  /** Whether transactions can be added: not while a YNAB import is unfinished. */
  canAdd: boolean;
  toApprove: number;
  /** Null when the plan doesn't share expenses, and undefined until that's known. */
  toShare: number | null | undefined;
}

const REPORTS_START = { report: "spending", range: "this-month" } as const;

/**
 * Each tab returns to where its section was left; the one that's open goes to its start, such as the list of accounts.
 * In the middle, the coin adds a transaction from any screen. A plan that doesn't share has Activity in Settle up's place.
 */
export function PhoneTabs(props: PhoneTabsProps) {
  // Nothing on a wider screen, which has the sidebar, so it loads nothing there either.
  return useWide() ? null : <Tabs {...props} />;
}

function Tabs({ planId, on, accountId, canAdd, toApprove, toShare }: PhoneTabsProps) {
  const queryClient = useQueryClient();
  const tab = (id: PhoneTabsProps["on"]) => ({
    "aria-current": on === id ? ("page" as const) : undefined,
    className: cx(tabClass, on === id ? "text-ink" : "text-slate"),
  });
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-30 flex [body:has(.amount-keys)_&]:hidden border-t border-rule bg-chalk pb-[env(safe-area-inset-bottom)]"
    >
      <Link
        {...(on === "accounts"
          ? { to: "/plans/$planId/accounts", params: { planId } }
          : lastAccountsLink(planId, queryClient))}
        {...tab("accounts")}
      >
        <Icon name="accounts" on={on === "accounts"} />
        Accounts
        <Count count={toApprove} noun={["transaction to approve", "transactions to approve"]} />
      </Link>
      <Link
        {...(on === "plan" ? { to: "/plans/$planId", params: { planId } } : lastMonthLink(planId))}
        {...tab("plan")}
      >
        <Icon name="plan" on={on === "plan"} />
        Plan
      </Link>
      <AddTab planId={planId} accountId={accountId} canAdd={canAdd} />
      {toShare === undefined ? (
        <span className="flex-1" />
      ) : toShare === null ? (
        <Link to="/plans/$planId/activity" params={{ planId }} {...tab("activity")}>
          <Icon name="activity" on={on === "activity"} />
          Activity
        </Link>
      ) : (
        <Link to="/plans/$planId/settle" params={{ planId }} {...tab("settle")}>
          <Icon name="settle" on={on === "settle"} />
          Settle up
          <Count count={toShare} noun={["transaction to add to a tab", "transactions to add to a tab"]} />
        </Link>
      )}
      <Link
        {...(on === "reports"
          ? { to: "/plans/$planId/reports", params: { planId }, search: REPORTS_START }
          : lastReportLink(planId, REPORTS_START))}
        {...tab("reports")}
      >
        <Icon name="reports" on={on === "reports"} />
        Reports
      </Link>
    </nav>
  );
}

const tabClass =
  "relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[0.75rem] font-semibold outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus active:text-ink";

/** The logo's coin over its slot. Pressing it pushes the coin in, and what it opens rises from there. */
function AddTab({ planId, accountId, canAdd }: Pick<PhoneTabsProps, "planId" | "accountId" | "canAdd">) {
  const accounts = useQuery(accountsQuery(planId)).data?.accounts ?? [];
  const groups = useQuery(categoriesQuery(planId)).data?.groups ?? [];
  // Ready before anyone types a payee: ones that arrive later don't open the list.
  usePrefetchQuery(payeesQuery(planId));
  const readOnly = useReadOnly();
  const today = useToday();
  const [draft, setDraft] = useState<TransactionDraft | null>(null);
  const start = accounts.find((a) => a.id === accountId && !a.closed) ?? startingAccount(accounts, lastAccount(planId));
  return (
    <>
      <AriaButton
        aria-label="Add a transaction"
        isDisabled={!canAdd || !start || readOnly}
        onPress={() => start && setDraft(newDraft(start.id, today))}
        className={cx(tabClass, "group cursor-default justify-end pb-[5px] text-ink data-disabled:text-slate")}
      >
        <span aria-hidden="true" className="absolute -top-[19px] h-[50px] w-[58px] group-data-disabled:opacity-50">
          <span className="absolute inset-x-0 bottom-0 h-3 rounded-full bg-ink" />
          <span className="absolute inset-x-0 -top-1 bottom-1 overflow-hidden rounded-b-[6px]">
            <span className="absolute top-1 left-1/2 grid size-[46px] -translate-x-1/2 place-items-center rounded-full border-[3px] border-coin-edge bg-marigold text-coin-text transition-transform group-data-pressed:translate-y-2.5">
              <svg viewBox="0 0 16 16" className="size-5">
                <path
                  d="M8 2.5v11M2.5 8h11"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
              </svg>
            </span>
          </span>
        </span>
        Add
      </AriaButton>
      <TransactionDialog
        planId={planId}
        draft={draft}
        accounts={accounts}
        groups={groups}
        onClose={() => setDraft(null)}
      />
    </>
  );
}

function Count({ count, noun }: { count: number; noun: [string, string] }) {
  return (
    <CountBadge
      count={count}
      noun={noun}
      className="absolute top-0.5 left-[calc(50%+10px)] h-5 min-w-5 px-1 text-[0.6875rem]"
    />
  );
}

/** The open section's icon sits in a pill, so colour isn't the only sign of it. */
function Icon({ name, on }: { name: SectionIconName; on: boolean }) {
  return (
    <span className={cx("grid h-7 w-12 place-items-center rounded-full", on && "bg-sage")}>
      <SectionIcon name={name} strong={on} />
    </span>
  );
}
