/**
 * Cloudflare's free plan stops D1 for the rest of the day (in UTC) once the account has used its daily
 * rows, reads included, so every request fails until then. This says so, in place of an unexplained error.
 */

/** When the next day starts in UTC, as Unix milliseconds: Cloudflare's daily limits start again then. */
export function nextUtcDay(now: number): number {
  const day = 24 * 60 * 60 * 1000;
  return (Math.floor(now / day) + 1) * day;
}

/** Whether D1 refused a query because a daily limit is used up. Matched on its message: it gives no code. */
export function isDailyLimit(err: unknown): boolean {
  for (let e: unknown = err; e; e = (e as { cause?: unknown }).cause) {
    if (
      /\bD1\b.*\b(daily|free tier|free plan)\b.*\blimit|\blimit\b.*\bD1\b.*\b(daily|per day)\b/i.test(
        String((e as Error).message ?? e),
      )
    )
      return true;
  }
  return false;
}
