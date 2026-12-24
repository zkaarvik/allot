/**
 * The sidebar of a wide screen: the logo, the plan switcher, the sections, every account and Settings. Its edge
 * can be dragged, and it collapses to a strip of icons, where Accounts opens the list of them. A narrower screen
 * always has the strip.
 */
import { Link } from "@tanstack/react-router";
import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef } from "react";
import { Button as AriaButton } from "react-aria-components";
import { AccountNav } from "./accounts/AccountNav";
import { AccountsPopover } from "./accounts/AccountsPopover";
import {
  draggedTo,
  roomFor,
  saveSidebar,
  showSidebar,
  type Sidebar as SidebarState,
  sidebarNow,
  stepped,
  STRIP,
  USUAL,
  useSidebar,
  WIDEST,
} from "./lib/sidebar";
import { useBeside, useStrip } from "./lib/useBeside";
import { type Plan, PlanMenu } from "./PlanMenu";
import { sectionLink, Sections, type SectionsProps, stripLink, StripName } from "./Sections";
import { cx } from "./ui/cx";
import { Logo } from "./ui/Logo";

interface SidebarProps {
  sections: Omit<SectionsProps, "layout" | "className" | "accounts">;
  plans: Plan[];
  /** The account that's open. */
  accountId: string | undefined;
  /** The plan has only part of an import, so its accounts would be wrong and aren't listed. */
  importing: boolean;
}

export function Sidebar({ sections, plans, accountId, importing }: SidebarProps) {
  const { planId, on } = sections;
  const collapsed = useStrip();
  /** Whether there's room for the whole sidebar, and so a choice. */
  const resizable = useBeside();
  const allAccounts = on === "accounts" && !accountId;
  const inSettings = on === "settings";
  return (
    <div
      className={cx(
        "sticky top-[var(--status-bar,0px)] flex h-[calc(100dvh-var(--status-bar,0px))] w-[68px] flex-none flex-col border-r border-rule bg-chalk [--panel-x:10px] lg:w-(--sidebar)",
      )}
    >
      <header
        className={cx(
          "flex flex-none items-center",
          collapsed ? "flex-col gap-1.5 pt-3 pb-2" : "min-h-12 gap-2 pr-2 pl-4",
        )}
      >
        <Link
          to="/plans/$planId"
          params={{ planId }}
          aria-label="Allot: this month's plan"
          className="flex-none rounded-tab outline-none focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Logo short={collapsed} />
        </Link>
        {plans.length > 1 && (
          <PlanMenu
            planId={planId}
            plans={plans}
            label="Plans"
            short={collapsed}
            className={collapsed ? "sm:gap-0.5! sm:px-1!" : "ml-auto"}
          />
        )}
      </header>
      {/* On a short screen the sections and accounts scroll on their own, between the logo and Settings. */}
      <div className={cx("flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-3", collapsed ? "px-1.5" : "px-2")}>
        {collapsed ? (
          <Sections
            {...sections}
            layout="strip"
            className="gap-1"
            {...(!importing && {
              accounts: (content: ReactNode) => (
                <AccountsPopover planId={planId} selected={accountId} all={allAccounts}>
                  <AriaButton className={stripLink(on === "accounts")}>{content}</AriaButton>
                </AccountsPopover>
              ),
            })}
          />
        ) : (
          <>
            <Sections {...sections} layout="stacked" className="gap-px" />
            {!importing && <AccountNav planId={planId} selected={accountId} all={allAccounts} sidebar />}
          </>
        )}
      </div>
      <div
        className={cx(
          "flex flex-none border-t border-rule py-1.5",
          collapsed ? "flex-col gap-1 px-1.5" : "items-center gap-1 px-2",
        )}
      >
        <Link
          to="/plans/$planId/settings"
          params={{ planId }}
          aria-current={inSettings ? "page" : undefined}
          className={
            collapsed
              ? stripLink(inSettings)
              : cx(sectionLink(inSettings), "flex-1", !inSettings && "text-slate! hover:text-ink!")
          }
        >
          {collapsed ? (
            <StripName icon="settings" on={inSettings}>
              Settings
            </StripName>
          ) : (
            "Settings"
          )}
        </Link>
        {resizable && <CollapseButton collapsed={collapsed} />}
      </div>
      {resizable && <Edge />}
    </div>
  );
}

function CollapseButton({ collapsed }: { collapsed: boolean }) {
  const label = collapsed ? "Expand the sidebar" : "Collapse the sidebar";
  return (
    <SidebarTip text={label}>
      <button
        type="button"
        aria-label={label}
        onClick={() => saveSidebar({ ...sidebarNow(), collapsed: !collapsed })}
        className="grid size-7 flex-none place-items-center self-center rounded-tab text-slate outline-none hover:bg-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-focus"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className={cx("size-4", collapsed && "rotate-180")}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M8 3.5 3.5 8 8 12.5M13 3.5 8.5 8l4.5 4.5" />
        </svg>
      </button>
    </SidebarTip>
  );
}

const SidebarTip = ({ text, children }: { text: string; children: ReactNode }) => (
  <span title={text} className="flex flex-none justify-center">
    {children}
  </span>
);

/** How far one press of an arrow key moves the edge. */
const STEP = 16;

/** The sidebar's edge: a separator that a pointer or the arrow keys move, and a double-click puts back. */
function Edge() {
  const sidebar = useSidebar();
  const drag = useRef<{ from: number; before: SidebarState; moved: boolean } | null>(null);
  const room = roomFor(sidebar);

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { from: e.clientX, before: sidebarNow(), moved: false };
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || (!d.moved && e.clientX === d.from)) return;
    d.moved = true;
    showSidebar(draggedTo(d.before, roomFor(d.before) + e.clientX - d.from));
  };
  // Also when the drag is cut short: what shows is what's kept.
  const onLostPointerCapture = () => {
    const moved = drag.current?.moved;
    drag.current = null;
    if (moved) saveSidebar(sidebarNow());
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    saveSidebar(stepped(sidebarNow(), e.key === "ArrowRight" ? STEP : -STEP));
  };

  return (
    <span
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Width of the sidebar"
      aria-valuemin={STRIP}
      aria-valuemax={WIDEST}
      aria-valuenow={room}
      aria-valuetext={sidebar.collapsed ? "Collapsed" : `${room} pixels`}
      title="Drag to change the width. Double-click to put it back."
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onLostPointerCapture={onLostPointerCapture}
      onDoubleClick={() => saveSidebar(USUAL)}
      onKeyDown={onKeyDown}
      className={cx(
        // On the border, and a little wider than it to be easy to catch.
        "absolute inset-y-0 -right-1.5 z-10 w-3 cursor-col-resize touch-none outline-none select-none",
        "after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-ink after:opacity-0 after:transition-opacity",
        "hover:after:opacity-40 focus-visible:after:bg-focus focus-visible:after:opacity-100 active:after:opacity-100",
      )}
    />
  );
}
