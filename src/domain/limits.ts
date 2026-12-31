/**
 * The most Allot stores in a field. The Worker refuses anything past these, and the YNAB import checks them
 * while it's looked over: by the time the Worker sees the rows, the plan has been cleared.
 */

/** A name typed in Allot. Those from YNAB can be longer. */
export const NAME_MAX = 100;

/** A month's note from YNAB. */
export const NOTES_MAX = 2000;

/** The largest amount typed or from a bank, either way, in minor units: $999,999,999.99. Totals can be larger. */
export const AMOUNT_MAX = 99_999_999_999;

/** What an import or an update from YNAB may bring, in characters, and lines for a split. */
export const IMPORT_LIMITS = { name: 200, memo: 500, payeeRaw: 200, lines: 50 } as const;
