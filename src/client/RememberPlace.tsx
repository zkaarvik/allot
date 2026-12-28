import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";
import { monthOf, todayIn } from "../domain/months";
import { placeAt, rememberPlace } from "./lib/lastPlace";
import { usePlanSettings } from "./lib/planSettings";

/** Remembers the open month, account or report, for the next time its section is opened. */
export function RememberPlace() {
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
