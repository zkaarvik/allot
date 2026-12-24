/**
 * The open plan's currency and its household's time zone, for every amount and every "today" on
 * screen (technical design §6.5, §14). The plan layout provides them from `/api/me`; anything that
 * shows money or dates sits inside it.
 */
import { useQuery } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext } from "react";
import { type Cents, type CurrencyCode, type FormatMoneyOptions, formatMoney } from "../../domain/money";
import { meQuery } from "./queries";

export interface PlanSettings {
  /** ISO 4217: every amount in the plan is in its minor unit. */
  currency: CurrencyCode;
  /** IANA time zone, where "today" is decided. */
  timeZone: string;
}

export const PlanSettingsContext = createContext<PlanSettings | null>(null);

export function usePlanSettings(): PlanSettings {
  const settings = useContext(PlanSettingsContext);
  if (!settings) throw new Error("usePlanSettings needs a plan: render it inside PlanSettingsFor.");
  return settings;
}

/** The plan's currency. */
export function useCurrency(): CurrencyCode {
  return usePlanSettings().currency;
}

/** `formatMoney` in the plan's currency, for text that isn't a `Money` element (labels, messages). */
export function useFormatMoney(): (amount: Cents, options?: FormatMoneyOptions) => string {
  const currency = useCurrency();
  return useCallback(
    (amount: Cents, options?: FormatMoneyOptions) => formatMoney(amount, currency, options),
    [currency],
  );
}

/**
 * Provides the plan's settings once `/api/me` has them. Renders nothing until then, and `fallback` when
 * the plan isn't in the household.
 */
export function PlanSettingsFor({
  planId,
  children,
  fallback = null,
}: {
  planId: string;
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const me = useQuery(meQuery);
  if (!me.data) return null;
  const plan = me.data.plans.find((p) => p.id === planId);
  if (!plan) return fallback;
  return (
    <PlanSettingsContext.Provider value={{ currency: plan.currency, timeZone: me.data.household.timeZone }}>
      {children}
    </PlanSettingsContext.Provider>
  );
}
