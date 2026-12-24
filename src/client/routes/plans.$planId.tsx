import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, Navigate, Outlet, useLocation } from "@tanstack/react-router";
import { useEffect } from "react";
import { isMonth, monthOf, todayIn } from "../../domain/months";
import { ApiError } from "../lib/api";
import { FollowingNote } from "../import/FollowingNote";
import { ImportUnfinished } from "../import/ImportUnfinished";
import { YnabWorkNote } from "../import/YnabWorkNote";
import { useReadOnly } from "../lib/connection";
import { placeAt, rememberPlace } from "../lib/lastPlace";
import { accountsQuery, useRedo, useUndo } from "../lib/plan";
import { PhoneHeader, type PhonePlace, PhoneTabs } from "../PhoneNav";
import { usePageTitle } from "../lib/pageTitle";
import { PlanSettingsFor, usePlanSettings } from "../lib/planSettings";
import type { Section } from "../Sections";
import { BackupBanner } from "../settings/BackupBanner";
import { settingsItemAt } from "../settings/sections";
import { SettingsFrame } from "../settings/SettingsFrame";
import { saveDailyScreens } from "../lib/savedData";
import { useEnterDue } from "../lib/scheduled";
import { settleCountQuery } from "../lib/settle";
import { useUndoKey } from "../lib/undoKey";
import { meQuery } from "../lib/queries";
import { useWide } from "../accounts/rows";
import { Sidebar } from "../Sidebar";
import { cx } from "../ui/cx";

export const Route = createFileRoute("/plans/$planId")({
  component: PlanLayout,
});

/** The sections as a phone's header names them. */
const SECTION_NAMES: Record<Section, string> = {
  plan: "Plan",
  accounts: "Accounts",
  activity: "Activity",
  reports: "Reports",
  settle: "Settle up",
  settings: "Settings",
};

/**
 * What's around every screen of a plan: the logo, the plan switcher and the sections. They're in
 * a sidebar that stays in view, with every account; a phone has them in its header and tabs.
 */
function PlanLayout() {
  const { planId } = Route.useParams();
  const wide = useWide();
  const pathname = useLocation({ select: (l) => l.pathname });
  const me = useQuery(meQuery);
  const accounts = useQuery(accountsQuery(planId));
  const settleCount = useQuery(settleCountQuery(planId));
  const allAccounts = useLocation({ select: (l) => (l.search as { view?: string }).view === "all" });
  const plans = me.data?.plans ?? [];

  // Once the open screen has loaded, save the daily screens for when there's no connection.
  const queryClient = useQueryClient();
  const readOnly = useReadOnly();
  const loaded = me.isSuccess && accounts.isSuccess;
  useEffect(() => {
    if (!loaded || readOnly) return;
    const timer = setTimeout(() => void saveDailyScreens(queryClient, planId), 3000);
    return () => clearTimeout(timer);
  }, [queryClient, planId, loaded, readOnly]);

  // Someone who has to be set up first, or in development to choose a user: the home page does both.
  if (me.error instanceof ApiError && (me.error.code === "unknown_user" || me.error.code.startsWith("dev_user_")))
    return <Navigate to="/" replace />;
  const noPlan = <NoPlan />;
  if (me.data && !plans.some((p) => p.id === planId)) return noPlan;

  const plan = plans.find((p) => p.id === planId);
  const importing = plan?.importing ?? false;
  const toApprove = importing ? 0 : (accounts.data?.accounts.reduce((sum, a) => sum + a.toApprove, 0) ?? 0);
  const ynabUpdatedAt = plan?.ynabUpdatedAt ?? null;
  const at = (section: string) => pathname.startsWith(`/plans/${planId}/${section}`);
  // Bank links, payee rules and the YNAB import are in the menu of Settings too.
  const settingsItem = settingsItemAt(pathname);
  const on: Section =
    settingsItem !== undefined
      ? "settings"
      : at("accounts")
        ? "accounts"
        : at("activity")
          ? "activity"
          : at("settle")
            ? "settle"
            : at("reports")
              ? "reports"
              : "plan";
  // From the address, like the section: the route's params come later, once the account's screen has loaded, and
  // until then All accounts would look open.
  const accountId = on === "accounts" ? pathname.split("/")[4] || undefined : undefined;
  // The month on the screen, which a phone has in its header.
  const openMonth = pathname.split("/")[3] ?? "";
  const toShare = settleCount.data?.sharing ? settleCount.data.toShare : null;
  const sections = { planId, on, toApprove, toShare };
  const place: PhonePlace =
    on === "accounts" && (accountId || allAccounts)
      ? { back: "accounts" }
      : settingsItem
        ? { back: "settings" }
        : on === "plan" && !importing && isMonth(openMonth)
          ? { month: openMonth }
          : { name: SECTION_NAMES[on] };
  return (
    // Every screen, and the accounts in the sidebar, show amounts in the plan's currency and dates in the household's time zone.
    <PlanSettingsFor planId={planId} fallback={noPlan}>
      <div className="sm:flex sm:items-start">
        {wide && <Sidebar sections={sections} plans={plans} accountId={accountId} importing={importing} />}
        <div
          className={cx(
            "min-w-0 flex-1 px-4 pb-28 sm:px-5 sm:pt-2.5 lg:max-w-[1440px]",
            readOnly ? "pt-4" : "pt-[max(1rem,env(safe-area-inset-top))]",
          )}
        >
          <PhoneHeader planId={planId} plans={plans} place={place} />
          <EnterDue planId={planId} enabled={loaded && !readOnly && !importing} />
          <RememberPlace />
          <UndoKey planId={planId} />
          <YnabWorkNote planId={planId} onImportPage={pathname.split("/").slice(3).join("/") === "import"} />
          {settingsItem === undefined ? (
            importing ? (
              <ImportUnfinished planId={planId} />
            ) : (
              <>
                <BackupBanner planId={planId} />
                {on === "plan" && ynabUpdatedAt !== null && <FollowingNote planId={planId} updatedAt={ynabUpdatedAt} />}
                <Outlet />
              </>
            )
          ) : (
            <SettingsFrame planId={planId} open={settingsItem}>
              <Outlet />
            </SettingsFrame>
          )}
          <PhoneTabs
            planId={planId}
            on={on === "settings" ? null : on}
            accountId={accountId}
            canAdd={!importing}
            toApprove={toApprove}
            toShare={settleCount.isPending ? undefined : toShare}
          />
        </div>
      </div>
    </PlanSettingsFor>
  );
}

/** Enters scheduled transactions that are due, on whichever screen the plan is opened. */
function EnterDue({ planId, enabled }: { planId: string; enabled: boolean }) {
  useEnterDue(planId, enabled);
  return null;
}

/** Undoes with Ctrl-Z or Cmd-Z, and redoes with Shift too, on every screen of the plan. */
function UndoKey({ planId }: { planId: string }) {
  useUndoKey(planId, useUndo(planId), useRedo(planId));
  return null;
}

/** Remembers the open month, account or report, for the next time its section is opened. */
function RememberPlace() {
  const { timeZone } = usePlanSettings();
  const pathname = useLocation({ select: (l) => l.pathname });
  const search = useLocation({ select: (l) => l.search });
  useEffect(() => {
    const place = placeAt(pathname, search, monthOf(todayIn(timeZone, Date.now())));
    // The plan comes from the address too: on switching plans, the address changes before the route's params do.
    const planId = pathname.split("/")[2];
    if (place && planId) rememberPlace(planId, place);
  }, [pathname, search, timeZone]);
  return null;
}

function NoPlan() {
  usePageTitle("No plan at this address");
  return (
    <main className="mx-auto max-w-md px-6 py-16">
      <h1 className="font-display text-hero font-bold">There's no plan at this address</h1>
      <p className="mt-3 text-slate">The plan may have been removed, or it belongs to another household.</p>
      <Link to="/" className="mt-6 inline-block font-semibold underline">
        Open your own plan
      </Link>
    </main>
  );
}
