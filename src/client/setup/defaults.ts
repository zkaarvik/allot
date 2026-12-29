/** What the setup form starts with, worked out from the browser. All but the time zone can be changed before saving. */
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
