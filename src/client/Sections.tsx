/** The ways to a plan's sections: in the sidebar, or its strip of icons. */
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { lastAccountsLink, lastMonthLink, lastReportLink } from "./lib/lastPlace";
import { CountBadge } from "./ui/CountBadge";
import { cx } from "./ui/cx";
import { SectionIcon, type SectionIconName } from "./ui/SectionIcon";

const REPORTS_START = { report: "spending", range: "12-months" } as const;

export type Section = "plan" | "accounts" | "activity" | "reports" | "settle" | "settings";

/** One section's link; `on` marks the section that's open. */
export const sectionLink = (on: boolean) =>
  cx(
    "rounded-tab px-2.5 py-1 font-semibold whitespace-nowrap text-ink outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
    on ? "bg-nav" : "hover:bg-raised",
  );

/** A section in the collapsed sidebar: its sign over its name. */
export const stripLink = (on: boolean) =>
  cx(
    "relative flex min-h-12 w-full cursor-default flex-col items-center justify-center gap-0.5 rounded-tab text-[0.6875rem] leading-tight font-semibold outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
    on ? "bg-nav text-ink" : "text-slate hover:bg-raised hover:text-ink",
  );

export function StripName({ icon, on, children }: { icon: SectionIconName; on: boolean; children: ReactNode }) {
  return (
    <>
      <SectionIcon name={icon} strong={on} />
      <span>{children}</span>
    </>
  );
}

export interface SectionsProps {
  planId: string;
  on: Section;
  toApprove: number;
  /** How many items wait to be shared, or null when nothing is shared with anyone. */
  toShare: number | null;
  /** "stacked" in the whole sidebar, with the counts in a column down the right; "strip" in the strip of icons. */
  layout: "stacked" | "strip";
  /** In the strip: what Accounts is, around its sign and count, since the accounts aren't listed under it there. */
  accounts?: (content: ReactNode) => ReactNode;
  className: string;
}

export function Sections({ planId, on, toApprove, toShare, layout, accounts, className }: SectionsProps) {
  const strip = layout === "strip";
  const queryClient = useQueryClient();
  const link = (section: Section) => {
    const open = on === section;
    return {
      "aria-current": open ? ("page" as const) : undefined,
      className: strip
        ? stripLink(open)
        : // The account that's open is highlighted in the list below, so Accounts only has brighter text: one highlight at a time.
          cx(
            sectionLink(open && section !== "accounts"),
            "flex items-center justify-between",
            !open && "text-slate! hover:text-ink!",
          ),
    };
  };
  const name = (section: Section, text: string) =>
    strip ? (
      <StripName icon={section} on={on === section}>
        {text}
      </StripName>
    ) : (
      text
    );
  /** In the strip a count is at the corner of the sign. */
  const corner = "absolute top-0.5 left-[calc(50%+5px)]";
  const accountsContent = (
    <>
      {name("accounts", "Accounts")}
      {toApprove > 0 && (
        <>
          {" "}
          {/* No taller than the link's text, so the link keeps its height. */}
          <CountBadge
            count={toApprove}
            noun={["transaction to approve", "transactions to approve"]}
            className={strip ? cx(corner, "h-4! min-w-4! px-1! text-[0.6875rem]!") : "h-[18px] min-w-6 align-middle"}
          />
        </>
      )}
    </>
  );
  return (
    <nav aria-label="Main" className={cx("flex flex-col", className)}>
      {/* Each returns to where its section was left; the one that's open goes to its start. */}
      <Link
        {...(on === "plan" ? { to: "/plans/$planId", params: { planId } } : lastMonthLink(planId))}
        {...link("plan")}
      >
        {name("plan", "Plan")}
      </Link>
      {accounts ? (
        accounts(accountsContent)
      ) : (
        <Link
          {...(on === "accounts"
            ? { to: "/plans/$planId/accounts", params: { planId } }
            : lastAccountsLink(planId, queryClient))}
          {...link("accounts")}
        >
          {accountsContent}
        </Link>
      )}
      <Link to="/plans/$planId/activity" params={{ planId }} {...link("activity")}>
        {name("activity", "Activity")}
      </Link>
      <Link
        {...(on === "reports"
          ? { to: "/plans/$planId/reports", params: { planId }, search: REPORTS_START }
          : lastReportLink(planId, REPORTS_START))}
        {...link("reports")}
      >
        {name("reports", "Reports")}
      </Link>
      {toShare !== null && (
        <Link to="/plans/$planId/settle" params={{ planId }} {...link("settle")}>
          {name("settle", "Settle up")}
          {toShare > 0 && (
            <span
              className={cx(
                "tabular rounded-tab border border-wheat text-center font-bold text-ink",
                strip
                  ? cx(corner, "min-w-4 bg-chalk px-1 text-[0.6875rem] leading-[14px]")
                  : "min-w-6 px-1.5 text-small",
              )}
            >
              {toShare}
              <span className="sr-only"> to add to a tab</span>
            </span>
          )}
        </Link>
      )}
    </nav>
  );
}
