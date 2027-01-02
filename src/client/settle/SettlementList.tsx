import { Link } from "@tanstack/react-router";
import { dayLabel } from "../../domain/dates";
import { cents } from "../../domain/money";
import { todayIn } from "../../domain/months";
import { useCurrency, usePlanSettings } from "../lib/planSettings";
import { pageSearch, type SettledTab, type SettleView, type SettleWrites } from "../lib/settle";
import { askToUndoSettlement } from "../lib/settlementUndo";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { clipped } from "../ui/clipped";
import { cx } from "../ui/cx";
import { rowRule } from "../ui/Panel";
import { otherOf, owedText, type Plan, sideOf } from "./shares";

/** What goes under the tab's name on a phone. */
const phoneDetail = "max-sm:text-small max-sm:text-slate";

/** Past settlements, each with who owed whom and Undo, and opening its receipt. */
export function SettlementList({
  settlements,
  v,
  me,
  writes,
  full = false,
  page,
}: {
  settlements: readonly SettledTab[];
  v: SettleView;
  me: Plan;
  writes: SettleWrites;
  /** The list of every settlement: a receipt opened from it goes back there, and on a phone each has two lines. */
  full?: boolean;
  /** Which page of that list this is. */
  page?: number;
}) {
  const currency = useCurrency();
  const { timeZone } = usePlanSettings();
  const today = useToday();
  const other = otherOf(v, me.id).personName;
  return (
    <ul aria-label="Settlements">
      {settlements.map((settlement) => {
        const owed = owedText(
          other,
          cents(sideOf(v, me.id) === "A" ? settlement.netA : -settlement.netA || 0),
          currency,
        );
        return (
          <li key={settlement.id} className={cx("flex items-center gap-x-2.5", rowRule())}>
            <Link
              to="/plans/$planId/settle/$settlementId"
              params={{ planId: me.id, settlementId: settlement.id }}
              search={full ? { from: "all", ...pageSearch(page) } : {}}
              className={cx(
                "group -mx-2.5 flex min-h-10 min-w-0 flex-1 cursor-default items-center gap-x-2.5 rounded-tab px-2.5 text-left outline-none hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus sm:min-h-7",
                full && "max-sm:flex-wrap max-sm:justify-between max-sm:py-2",
              )}
            >
              <span className={cx("tabular w-[100px] flex-none max-sm:w-auto", full && phoneDetail)}>
                {dayLabel(todayIn(timeZone, settlement.settledAt), today)}
              </span>
              <span
                {...clipped()}
                className={cx(
                  "min-w-0 flex-1 truncate group-hover:underline",
                  full && "max-sm:order-first max-sm:basis-full",
                )}
              >
                {settlement.tabName}
              </span>
              <span className={cx("flex-none", full && phoneDetail)}>{owed}</span>
            </Link>
            <Button
              saves
              size="small"
              variant="quiet"
              className="-mr-3.5 sm:-mr-2.5 sm:min-h-6! sm:py-0!"
              aria-label={`Undo settling ${settlement.tabName}`}
              isDisabled={writes.undoSettlement.pending}
              onPress={() =>
                askToUndoSettlement({
                  settlement: `${settlement.tabName}: ${owed}`,
                  undo: () => void writes.undoSettlement.run(settlement.id).catch(() => {}),
                })
              }
            >
              Undo
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
