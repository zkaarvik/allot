import { useEffect, useState } from "react";
import { type Month, monthOf, todayIn } from "../../domain/months";
import { usePlanSettings } from "./planSettings";

/** Today's date in the household's time zone, updated if the page stays open past midnight. */
export function useToday(): string {
  const { timeZone } = usePlanSettings();
  const [date, setDate] = useState(() => todayIn(timeZone, Date.now()));
  useEffect(() => {
    const update = () => setDate(todayIn(timeZone, Date.now()));
    update();
    const timer = setInterval(update, 60_000);
    return () => clearInterval(timer);
  }, [timeZone]);
  return date;
}

/** This month in the household's time zone, updated if the page stays open into the next month. */
export function useThisMonth(): Month {
  return monthOf(useToday());
}
