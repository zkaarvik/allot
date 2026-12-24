/** What the setup form starts with, worked out from the browser. Everything can be changed before saving. */
import { BANK_COUNTRIES, DEFAULT_BANK_COUNTRY } from "../../domain/household";
import { DEFAULT_TIME_ZONE } from "../../domain/months";

export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIME_ZONE;

/** The country a time zone is in, where the browser can say. Its language is a poor clue: many Canadians' browsers are in US English. */
export function countryOf(timeZone: string): string {
  const zonesIn = (country: string): string[] => {
    const locale = new Intl.Locale("und", { region: country }) as Intl.Locale & {
      getTimeZones?: () => string[] | undefined;
    };
    return locale.getTimeZones?.() ?? [];
  };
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
