/** Dates for people to read (product plan §3.2): "Dec 13", or "Dec 13, 2025" outside the current year. */

const shortFormat = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric", timeZone: "UTC" });

function utc(date: string): Date {
  return new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))));
}

/** A `YYYY-MM-DD` date as "Dec 13", with the year added when it isn't the year of `today`. */
export function dayLabel(date: string, today: string): string {
  // en-CA writes "Dec. 13"; the writing rules use "Dec 13".
  const label = shortFormat.format(utc(date)).replace(".", "");
  return date.slice(0, 4) === today.slice(0, 4) ? label : `${label}, ${date.slice(0, 4)}`;
}

/** The `YYYY-MM-DD` date `days` days after `date` (before, when negative). */
export function addDays(date: string, days: number): string {
  const d = utc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole days from `a` to `b`: positive when `b` is later. */
export function daysBetween(a: string, b: string): number {
  return Math.round((utc(b).getTime() - utc(a).getTime()) / 86_400_000);
}
