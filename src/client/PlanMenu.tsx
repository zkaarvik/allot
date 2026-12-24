/** The plan switcher: a button naming the open plan, with a menu of every plan in the household. */
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";
import { lastAccountsLink } from "./lib/lastPlace";
import { cx } from "./ui/cx";
import { ActionItem, ActionMenu, ActionSection, ActionSeparator } from "./ui/Menu";

export interface Plan {
  id: string;
  name: string;
  personName: string;
}

function Initial({ plan, current }: { plan: Plan; current: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        "grid size-7 flex-none sm:size-5 sm:text-small place-items-center rounded-full font-display font-extrabold",
        current ? "bg-marigold text-coin-text" : "bg-sage text-ink",
      )}
    >
      {plan.personName.slice(0, 1)}
    </span>
  );
}

/** `children` are more menu items, under the plans. `short` leaves the plan's name to screen readers. */
export function PlanMenu({
  planId,
  plans,
  label,
  className,
  short = false,
  children,
}: {
  planId: string;
  plans: Plan[];
  label: string;
  className?: string;
  short?: boolean;
  children?: ReactNode;
}) {
  const location = useLocation();
  const router = useRouter();
  const queryClient = useQueryClient();
  const current = plans.find((p) => p.id === planId);
  if (!current) return null;

  /** The same section (or month) in another plan; an account belongs to one plan, so that goes to the account last open in the other. */
  function addressIn(id: string) {
    if (id === planId) return location.href;
    const [, , , section, detail] = location.pathname.split("/");
    if (section === "accounts") return router.buildLocation(lastAccountsLink(id, queryClient)).href;
    // The plans have the same settings, so the same one opens in the other.
    if (section === "settings" && detail) return `/plans/${id}/settings/${detail}`;
    return `/plans/${id}${section ? `/${section}` : ""}${section === "reports" ? location.searchStr : ""}`;
  }

  return (
    <ActionMenu
      label={label}
      trigger={
        <AriaButton
          className={cx(
            "relative flex min-h-11 min-w-0 items-center gap-2 rounded-full bg-raised py-1 pr-3 pl-2 font-semibold sm:min-h-8 sm:rounded-control sm:bg-transparent sm:py-0.5 sm:pr-2 sm:pl-1.5 sm:data-hovered:bg-raised outline-none data-hovered:bg-raised/70 data-focus-visible:outline-2 data-focus-visible:outline-focus",
            className,
          )}
        >
          <Initial plan={current} current />
          <span className={short ? "sr-only" : "truncate"}>{current.name}</span>
          <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 flex-none">
            <path
              d="M4 6l4 4 4-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </AriaButton>
      }
    >
      {plans.length > 1 && (
        <ActionSection title="Open a plan">
          {plans.map((plan) => (
            <ActionItem key={plan.id} textValue={plan.name} href={addressIn(plan.id)}>
              <span className="flex min-w-0 items-center gap-2.5">
                <Initial plan={plan} current={plan.id === planId} />
                <span className="truncate">{plan.name}</span>
              </span>
              {plan.id === planId && <span className="flex-none text-small text-slate">Open now</span>}
            </ActionItem>
          ))}
        </ActionSection>
      )}
      {plans.length > 1 && children && <ActionSeparator />}
      {children}
    </ActionMenu>
  );
}
