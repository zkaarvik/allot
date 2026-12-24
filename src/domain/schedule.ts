/**
 * When a scheduled transaction is due (product plan §5.3). Every date is worked out from the schedule's
 * first date, never from the one before, so a schedule on the 31st that falls on Feb 28 is back on the
 * 31st in March.
 */
import { addDays, daysBetween } from "./dates";
import { addMonths, monthOf } from "./months";

/** The names YNAB uses, so imported schedules keep their exact rhythm. "never" is due once. */
export type ScheduleFrequency =
  | "never"
  | "daily"
  | "weekly"
  | "everyOtherWeek"
  | "twiceAMonth"
  | "every4Weeks"
  | "monthly"
  | "everyOtherMonth"
  | "every3Months"
  | "every4Months"
  | "twiceAYear"
  | "yearly"
  | "everyOtherYear";

const DAYS: Partial<Record<ScheduleFrequency, number>> = { daily: 1, weekly: 7, everyOtherWeek: 14, every4Weeks: 28 };
const MONTHS: Partial<Record<ScheduleFrequency, number>> = {
  monthly: 1,
  everyOtherMonth: 2,
  every3Months: 3,
  every4Months: 4,
  twiceAYear: 6,
  yearly: 12,
  everyOtherYear: 24,
};

/** `day` in `month`, or the month's last day when it's shorter. */
function dayInMonth(month: string, day: number): string {
  const last = Number(addDays(`${addMonths(month, 1)}-01`, -1).slice(8));
  return `${month}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

const monthsBetween = (a: string, b: string) =>
  (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));

/** The schedule's first date after `after`, or null when there's none left. */
export function nextScheduledDate(frequency: ScheduleFrequency, firstDate: string, after: string): string | null {
  if (firstDate > after) return firstDate;
  if (frequency === "never") return null;

  const days = DAYS[frequency];
  if (days !== undefined) return addDays(firstDate, (Math.floor(daysBetween(firstDate, after) / days) + 1) * days);

  const start = monthOf(firstDate);
  const day = Number(firstDate.slice(8));
  if (frequency === "twiceAMonth") {
    // Two days 15 apart: the 1st and 16th, or the 15th and the 30th.
    const pair = day <= 15 ? [day, day + 15] : [day - 15, day];
    for (let month = monthOf(after); ; month = addMonths(month, 1)) {
      const found = pair.map((d) => dayInMonth(month, d)).find((date) => date > after);
      if (found) return found;
    }
  }

  const step = MONTHS[frequency]!;
  let count = Math.max(0, Math.floor(monthsBetween(start, monthOf(after)) / step));
  for (; ; count++) {
    const date = dayInMonth(addMonths(start, count * step), day);
    if (date > after) return date;
  }
}

/** The schedule's dates from `nextDate` up to `through`, at most `limit` of them. */
export function scheduledDates(
  schedule: { frequency: ScheduleFrequency; firstDate: string; nextDate: string },
  through: string,
  limit: number,
): string[] {
  const dates: string[] = [];
  for (let date: string | null = schedule.nextDate; date !== null && date <= through && dates.length < limit;) {
    dates.push(date);
    date = nextScheduledDate(schedule.frequency, schedule.firstDate, date);
  }
  return dates;
}

/** How far from its date a scheduled transaction can arrive from the bank, as for ones entered by hand. */
export const SCHEDULE_MATCH_DAYS = 4;

interface UpcomingSchedule {
  id: string;
  accountId: string;
  transferAccountId: string | null;
  amount: number;
  nextDate: string;
}

/**
 * Which new bank transactions are a scheduled one that isn't due yet (product plan §5.3): the same
 * amount in the same account, within `SCHEDULE_MATCH_DAYS`, the closest dates first. Either side of a
 * scheduled transfer counts, and both can arrive together; otherwise each schedule is used once. Answers
 * schedule ids by transaction id.
 */
export function matchSchedules(
  transactions: readonly { id: string; accountId: string; date: string; amount: number }[],
  schedules: readonly UpcomingSchedule[],
): Map<string, string> {
  const options = transactions.flatMap((t) =>
    schedules.flatMap((s) => {
      const here = s.accountId === t.accountId && s.amount === t.amount;
      const otherSide = s.transferAccountId === t.accountId && s.amount === -t.amount;
      const gap = Math.abs(daysBetween(s.nextDate, t.date));
      return (here || otherSide) && gap <= SCHEDULE_MATCH_DAYS
        ? [{ t: t.id, s: s.id, side: `${s.id}|${t.accountId}`, gap }]
        : [];
    }),
  );
  options.sort((a, b) => a.gap - b.gap || a.t.localeCompare(b.t) || a.s.localeCompare(b.s));
  const found = new Map<string, string>();
  const used = new Set<string>();
  for (const { t, s, side } of options) {
    if (found.has(t) || used.has(side)) continue;
    found.set(t, s);
    used.add(side);
  }
  return found;
}
