/** When backups are made (technical design §16). */

/** Every Sunday at 11:00 UTC (4 a.m. in Vancouver), an hour before the daily sync. The same as in cloudflare.config.ts. */
export const BACKUP_CRON = "0 11 * * SUN";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The first time after `now` that the cron runs. */
export function nextBackupAt(now: number): number {
  const day = new Date(now);
  const sunday = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() - day.getUTCDay(), 11);
  return sunday > now ? sunday : sunday + 7 * DAY;
}

/** Longer than this without a backup, and a weekly one was missed. */
export const OVERDUE_AFTER = 8 * DAY;

/** A backup takes minutes. Still running after this, its retries are used up or it stopped without a word. */
export const STUCK_AFTER = 6 * HOUR;
