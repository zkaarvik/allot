/** The plan switcher: a button naming the open plan, with a menu of every plan in the household. */
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";
import { lastAccountsLink } from "./lib/lastPlace";
import { cx } from "./ui/cx";
import { ActionItem, ActionMenu, ActionSection, ActionSeparator } from "./ui/Menu";
import { ArrowDown } from "./ui/icons";
import { Initial } from "./ui/Initial";

export interface Plan {
  id: string;
  name: string;
  personName: string;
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
          <Initial name={current.personName} you className="size-7 sm:size-5 sm:text-small" />
          <span className={short ? "sr-only" : "truncate"}>{current.name}</span>
          <ArrowDown />
        </AriaButton>
      }
    >
      {plans.length > 1 && (
        <ActionSection title="Open a plan">
          {plans.map((plan) => (
            <ActionItem key={plan.id} textValue={plan.name} href={addressIn(plan.id)}>
              <span className="flex min-w-0 items-center gap-2.5">
                <Initial name={plan.personName} you={plan.id === planId} className="size-7 sm:size-5 sm:text-small" />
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
