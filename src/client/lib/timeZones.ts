/** Time zones, with names people read. */

/** The time zones a country uses, or none where the browser can't say. */
export function zonesIn(country: string): string[] {
  const locale = new Intl.Locale("und", { region: country }) as Intl.Locale & {
    getTimeZones?: () => string[] | undefined;
  };
  return locale.getTimeZones?.() ?? [];
}

/** Places whose code is an old spelling, or leaves out punctuation. */
const places: Record<string, string> = {
  "America/Coral_Harbour": "Atikokan",
  "America/Godthab": "Nuuk",
  "America/St_Johns": "St. John's",
  "Antarctica/DumontDUrville": "Dumont d’Urville",
  "Asia/Calcutta": "Kolkata",
  "Asia/Katmandu": "Kathmandu",
  "Asia/Rangoon": "Yangon",
  "Asia/Saigon": "Ho Chi Minh City",
  "Europe/Kiev": "Kyiv",
};

/** "America/Vancouver" is Vancouver, and "America/Indiana/Knox" is Knox, Indiana. */
function placeOf(zone: string): string {
  const [place = zone, region] = zone.replace(/_/g, " ").split("/").slice(1).reverse();
  return places[zone] ?? (region ? `${place}, ${region}` : place);
}

/**
 * "Pacific time", or "Central standard time" where the clocks don't change. Some browsers add a place, as in
 * "Pacific Time (United States)", which the name already has. A zone with only an offset, such as UTC, has none.
 */
function kindOfTime(zone: string): string | undefined {
  const kind = new Intl.DateTimeFormat("en-CA", { timeZone: zone, timeZoneName: "longGeneric" })
    .formatToParts(Date.now())
    .find((part) => part.type === "timeZoneName")
    ?.value.replace(/ \(.+\)$/, "")
    .replace(/( Standard| Mean)? Time$/, (end) => end.toLowerCase());
  return kind?.endsWith(" time") ? kind : undefined;
}

/** A time zone's name: "Vancouver (Pacific time)". */
export function timeZoneName(zone: string): string {
  const place = placeOf(zone);
  const kind = kindOfTime(zone);
  return !kind || kind === `${place} time` ? place : `${place} (${kind})`;
}
