import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { dayLabel } from "../../domain/dates";
import { cents } from "../../domain/money";
import { useReadOnly } from "../lib/connection";
import type { AccountSummary } from "../lib/plan";
import { useCurrency } from "../lib/planSettings";
import type { CategoryGroup } from "../lib/register";
import { repeatNames, type ScheduledItem, scheduledQuery, useScheduledWrites } from "../lib/scheduled";
import { clipped } from "../ui/clipped";
import { cx } from "../ui/cx";
import { keepFocus, nothingFocused } from "../ui/focus";
import { ActionItem, ActionMenu, MenuArea } from "../ui/Menu";
import { MoreButton } from "../ui/MoreButton";
import { Money } from "../ui/Money";
import { Panel, rowRule } from "../ui/Panel";
import { ArrowRight } from "../ui/icons";
import type { OpenTransaction } from "./Register";
import { focusRow, rowsOf } from "./rows";
import { draftFromScheduled, scheduleTakesCategory } from "./transactionForm";

interface UpcomingProps {
  planId: string;
  accountId: string | undefined;
  accounts: AccountSummary[];
  groups: CategoryGroup[];
  today: string;
  onOpen: (open: OpenTransaction) => void;
}

const OPEN_KEY = "allot-upcoming-open";
function wasOpen() {
  try {
    return localStorage.getItem(OPEN_KEY) !== null;
  } catch {
    return false;
  }
}

/** Scheduled transactions, above the register: the next date of each, and what to do with it (product plan §5.3). */
export function Upcoming({ planId, accountId, accounts, groups, today, onOpen }: UpcomingProps) {
  const currency = useCurrency();
  const readOnly = useReadOnly();
  const writes = useScheduledWrites(planId);
  const all = useQuery(scheduledQuery(planId)).data?.scheduled ?? [];
  const [open, setOpen] = useState(wasOpen);
  const items = accountId ? all.filter((t) => t.accountId === accountId || t.transferAccountId === accountId) : all;
  const first = items[0];
  // Nothing is left here to keep the focus when the last one goes, so it moves on to the first row below or above.
  const had = useRef<string | null>(null);
  useEffect(() => {
    const here = accountId ?? "all";
    if (!first && had.current === here && nothingFocused()) focusRow(rowsOf("approve")[0] ?? rowsOf("register")[0]);
    had.current = first ? here : null;
  }, [first, accountId]);
  if (!first) return null;

  const accountName = (id: string) => accounts.find((a) => a.id === id)?.name ?? "another account";
  const categoryName = (id: string) =>
    groups.flatMap((g) => g.categories).find((c) => c.id === id)?.name ?? "A deleted category";
  /** The amount as this register sees it: a transfer is seen from the account that's open. */
  const amountHere = (t: ScheduledItem) => cents(accountId && t.accountId !== accountId ? -t.amount : t.amount);
  const name = (t: ScheduledItem) => {
    if (!t.transferAccountId) return t.payee ?? "No payee";
    const other = accountId === t.transferAccountId ? t.accountId : t.transferAccountId;
    return `Transfer ${amountHere(t) < 0 ? "to" : "from"} ${accountName(other)}`;
  };
  const onBudget = (id: string) => accounts.find((a) => a.id === id)?.onBudget ?? false;
  const category = (t: ScheduledItem) => {
    if (t.lines.length > 1) return `Split, ${t.lines.length} categories`;
    const id = t.lines[0]?.categoryId;
    if (id) return categoryName(id);
    return scheduleTakesCategory(t, onBudget) ? "Needs a category" : null;
  };
  const toggle = () => {
    setOpen(!open);
    try {
      if (open) localStorage.removeItem(OPEN_KEY);
      else localStorage.setItem(OPEN_KEY, "1");
    } catch {
      // Without storage the panel starts closed next time.
    }
  };
  const run = (write: Promise<unknown>) => void write.catch(() => {});

  return (
    <Panel aria-label="Upcoming" className="pt-0.5 pb-0.5">
      <h2>
        <AriaButton
          aria-expanded={open}
          onPress={toggle}
          className="-mx-2.5 flex min-h-10 sm:min-h-8 w-[calc(100%+1.25rem)] cursor-default items-center gap-2 rounded-tab px-2.5 text-left outline-none data-focus-visible:outline-2 data-focus-visible:-outline-offset-2 data-focus-visible:outline-focus"
        >
          <ArrowRight className={cx("size-4 flex-none transition-transform", open && "rotate-90")} />
          <span className="flex-none font-display text-subtitle font-bold">{items.length} upcoming</span>
          {!open && (
            <span {...clipped()} className="min-w-0 truncate text-slate">
              Next: {name(first)}, {dayLabel(first.nextDate, today)}
            </span>
          )}
        </AriaButton>
      </h2>
      {open && (
        // The dates' column is as wide as the longest of them.
        <ul ref={keepFocus} className="gap-x-2.5 sm:grid sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
          {items.map((t) => {
            const date = dayLabel(t.nextDate, today);
            const detail = [accountId ? null : accountName(t.accountId), category(t), repeatNames[t.frequency], t.memo]
              .filter(Boolean)
              .join(", ");
            return (
              <MenuArea
                as="li"
                key={t.id}
                isDisabled={readOnly}
                className={cx(
                  "flex min-h-[52px] items-center gap-2.5 py-1 sm:col-span-full sm:grid sm:min-h-8 sm:grid-cols-subgrid sm:py-0",
                  rowRule(),
                )}
              >
                <span className="tabular whitespace-nowrap text-slate max-sm:hidden">{date}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span {...clipped()} className={cx("truncate font-medium", t.transferAccountId && "text-slate")}>
                    {name(t)}
                  </span>
                  <span {...clipped()} className="truncate text-small text-slate">
                    <span className="sm:hidden">{date}, </span>
                    {detail}
                  </span>
                </span>
                <Money amount={amountHere(t)} tone="flow" className="text-right font-semibold" />
                <ActionMenu
                  label={`${name(t)}, ${date}`}
                  trigger={<MoreButton label={`Options for ${name(t)}, ${date}`} isDisabled={readOnly} />}
                >
                  <ActionItem onAction={() => onOpen({ draft: draftFromScheduled(t, currency) })}>Edit</ActionItem>
                  <ActionItem onAction={() => run(writes.enter.run(t.id))}>Enter now</ActionItem>
                  {t.frequency !== "never" && (
                    <ActionItem onAction={() => run(writes.skip.run(t.id))}>Skip {date}</ActionItem>
                  )}
                  <ActionItem tone="danger" onAction={() => run(writes.remove.run(t.id))}>
                    Delete
                  </ActionItem>
                </ActionMenu>
              </MenuArea>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
