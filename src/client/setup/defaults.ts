/** What the setup form starts with, and what it needs before saving. Everything can be changed until then. */
import { BANK_COUNTRIES, DEFAULT_BANK_COUNTRY } from "../../domain/household";
import { DEFAULT_TIME_ZONE, isTimeZone } from "../../domain/months";
import { zonesIn } from "../lib/timeZones";

/** The browser's time zone. One that can't tell may say "Etc/Unknown", which the Worker would refuse. */
export const browserTimeZone = (zone = Intl.DateTimeFormat().resolvedOptions().timeZone) =>
  zone && isTimeZone(zone) ? zone : DEFAULT_TIME_ZONE;

/** The country a time zone is in, where the browser can say. Its language is a poor clue: many Canadians' browsers are in US English. */
export function countryOf(timeZone: string): string {
  return BANK_COUNTRIES.find((country) => zonesIn(country).includes(timeZone)) ?? DEFAULT_BANK_COUNTRY;
}

const currencies: Record<string, string> = {
  CA: "CAD",
  US: "USD",
  GB: "GBP",
  PL: "PLN",
  DK: "DKK",
  NO: "NOK",
  SE: "SEK",
};

/** The currency used in one of the countries banks can be linked in. The rest all use the euro. */
export const currencyIn = (country: string) => currencies[country] ?? "EUR";

/** The choice to make a new plan, among the IDs of plans that are waiting. */
export const NEW_PLAN = "new";

/** A new plan, unless others are waiting: then nothing, so nobody makes a second plan by mistake. */
export const startingPlan = (waiting: readonly { id: string }[]) => (waiting.length > 0 ? null : NEW_PLAN);

/** What's still missing from the form, or null when it can be sent. */
export function missingFrom(form: { name: string; planId: string | null; planName: string }): string | null {
  if (!form.name.trim()) return "Enter your name.";
  if (form.planId === null) return "Choose a plan, or choose Make a new plan.";
  if (form.planId === NEW_PLAN && !form.planName.trim()) return "Give your plan a name.";
  return null;
}
