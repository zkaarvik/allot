/**
 * Stable Allot IDs for imported rows (technical design §10.2). An imported row's ID is worked out from
 * the Allot plan and the row's YNAB ID, so importing the same file again gives the same IDs: a batch
 * sent twice is skipped (`INSERT OR IGNORE`), and the browser can link rows (a transfer's two sides, a
 * line and its transaction) without asking the Worker.
 *
 * The IDs have the same form as `ulid()`: 10 characters of time, then 16 of hash. A transaction's time
 * is its date, so imported transactions sort by date like those added by hand. The mapping checks the
 * IDs are all different (`map.ts`).
 */

import { hash128 } from "../hash";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function encode(value: bigint, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out = CROCKFORD[Number(value & 31n)] + out;
    value >>= 5n;
  }
  return out;
}

/** 80 bits of the hash. */
function hash80(text: string): bigint {
  const [a, b, c] = hash128(text);
  return (BigInt(a) << 48n) | (BigInt(b) << 16n) | BigInt(c & 0xffff);
}

/** Midday UTC on a `YYYY-MM-DD` date, in milliseconds. */
export function timeOfDate(date: string): number {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), 12);
}

/**
 * The Allot ID for an imported row. `kind` keeps different tables apart ("account", "transaction",
 * "line", …); `key` is the YNAB ID, or another stable key for rows YNAB doesn't have.
 */
export function importId(planId: string, kind: string, key: string, time = 0): string {
  return encode(BigInt(time), 10) + encode(hash80(`${planId}|${kind}|${key}`), 16);
}
