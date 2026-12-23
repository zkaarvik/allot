/** A calendar month as `YYYY-MM`. Months sort correctly as text. */
export type Month = string;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function isMonth(value: string): boolean {
  return MONTH.test(value);
}

/** The month a `YYYY-MM-DD` date falls in. */
export function monthOf(date: string): Month {
  if (!DATE.test(date)) throw new RangeError(`A date must look like 2026-12-13, not "${date}".`);
  return date.slice(0, 7);
}

function index(month: Month): number {
  if (!isMonth(month)) throw new RangeError(`A month must look like 2026-12, not "${month}".`);
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  return year * 12 + monthNumber - 1;
}

function fromIndex(value: number): Month {
  const year = Math.floor(value / 12);
  const monthNumber = (value % 12) + 1;
  return `${String(year).padStart(4, "0")}-${String(monthNumber).padStart(2, "0")}`;
}

/** The month `count` months after `month` (or before, when `count` is negative). */
export function addMonths(month: Month, count: number): Month {
  return fromIndex(index(month) + count);
}

/** Every month from `first` to `last`, inclusive. Empty when `last` is before `first`. */
export function monthRange(first: Month, last: Month): Month[] {
  const start = index(first);
  const end = index(last);
  const months: Month[] = [];
  for (let i = start; i <= end; i++) months.push(fromIndex(i));
  return months;
}

export function laterMonth(a: Month, b: Month): Month {
  return a >= b ? a : b;
}

const labelFormat = new Intl.DateTimeFormat("en-CA", { month: "long", year: "numeric", timeZone: "UTC" });

/** A month for people to read: "December 2026". */
export function monthLabel(month: Month): string {
  return labelFormat.format(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1)));
}

const nameFormat = new Intl.DateTimeFormat("en-CA", { month: "long", timeZone: "UTC" });

/** A month's name, with the year only when it isn't the year of `today` ("December", "January 2027"). */
export function monthName(month: Month, today: Month): string {
  if (month.slice(0, 4) !== today.slice(0, 4)) return monthLabel(month);
  return nameFormat.format(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1)));
}

/** Where "today" is decided unless the household chooses another time zone. */
export const DEFAULT_TIME_ZONE = "America/Vancouver";

const dateFormats = new Map<string, Intl.DateTimeFormat>();

function dateFormat(timeZone: string): Intl.DateTimeFormat {
  let format = dateFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    dateFormats.set(timeZone, format);
  }
  return format;
}

/** True for an IANA time zone the runtime knows ("America/Vancouver", "Asia/Tokyo"). */
export function isTimeZone(value: string): boolean {
  if (!/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(value) && value !== "UTC") return false;
  try {
    dateFormat(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Today's date (`YYYY-MM-DD`) in the household's time zone, where "today" is decided for every plan
 * (technical design §6.1).
 */
export function todayIn(timeZone: string, now: number): string {
  return dateFormat(timeZone).format(new Date(now));
}
