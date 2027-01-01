/** The lists the Settings screen chooses from, with names people read. */
import { BANK_COUNTRIES } from "../../domain/household";
import { planCurrencies } from "../../domain/money";
import { timeZoneName, zonesIn } from "../lib/timeZones";
import type { Choice } from "../ui/ChoiceSelect";

const currencyNames = new Intl.DisplayNames("en-CA", { type: "currency" });
const regionNames = new Intl.DisplayNames("en-CA", { type: "region" });

const byName = (a: Choice, b: Choice) => a.name.localeCompare(b.name, "en-CA");

/** New currencies that some browsers have no name for yet, and give back the code. */
const newCurrencies: Record<string, string> = {
  SLE: "Sierra Leonean Leone",
  XCG: "Caribbean Guilder",
  ZWG: "Zimbabwean Gold",
};

const currencyChoice = (code: string): Choice => ({
  id: code,
  name: `${newCurrencies[code] ?? currencyNames.of(code) ?? code} (${code})`,
});

let currencies: Choice[] | null = null;

/** Every currency in use: "Canadian Dollar (CAD)". A plan's own stays choosable when it's one that was retired. */
export function currencyChoices(current?: string): Choice[] {
  currencies ??= planCurrencies().map(currencyChoice).sort(byName);
  if (!current || currencies.some((c) => c.id === current)) return currencies;
  return [...currencies, currencyChoice(current)].sort(byName);
}

/** The countries whose banks Allot can link through Plaid. */
export function countryChoices(): Choice[] {
  return BANK_COUNTRIES.map((code) => ({ id: code, name: regionNames.of(code) ?? code })).sort(byName);
}

let zones: Choice[] | null = null;

/** Every time zone by name: first those of the country the household's banks are in, then the rest. */
export function timeZoneChoices(current: string, country: string): Choice[] {
  zones ??= Intl.supportedValuesOf("timeZone")
    .map((zone) => ({ id: zone, name: timeZoneName(zone) }))
    .sort(byName);
  // The runtime may list a zone under another name ("UTC"); the household's own stays choosable.
  const all = zones.some((z) => z.id === current) ? zones : [{ id: current, name: timeZoneName(current) }, ...zones];
  const likely = new Set(zonesIn(country));
  return [...all.filter((z) => likely.has(z.id)), ...all.filter((z) => !likely.has(z.id))];
}
