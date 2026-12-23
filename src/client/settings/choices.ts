/** The lists the Settings screen chooses from, with names people read. */
import { BANK_COUNTRIES } from "../../domain/household";
import { planCurrencies } from "../../domain/money";
import type { Choice } from "../ui/ChoiceSelect";

const currencyNames = new Intl.DisplayNames("en-CA", { type: "currency" });
const regionNames = new Intl.DisplayNames("en-CA", { type: "region" });

const byName = (a: Choice, b: Choice) => a.name.localeCompare(b.name, "en-CA");

let currencies: Choice[] | null = null;

/** Every currency a plan can be kept in: "Canadian Dollar (CAD)". */
export function currencyChoices(): Choice[] {
  currencies ??= planCurrencies()
    .map((code) => ({ id: code, name: `${currencyNames.of(code) ?? code} (${code})` }))
    .sort(byName);
  return currencies;
}

/** The countries whose banks Allot can link through Plaid. */
export function countryChoices(): Choice[] {
  return BANK_COUNTRIES.map((code) => ({ id: code, name: regionNames.of(code) ?? code })).sort(byName);
}

let zones: Choice[] | null = null;

/** Every time zone, as "America/Vancouver" with spaces for underscores. */
export function timeZoneChoices(current: string): Choice[] {
  zones ??= Intl.supportedValuesOf("timeZone").map((zone) => ({ id: zone, name: zone.replace(/_/g, " ") }));
  // The runtime may list a zone under another name ("UTC"); the household's own stays choosable.
  return zones.some((z) => z.id === current) ? zones : [{ id: current, name: current.replace(/_/g, " ") }, ...zones];
}
