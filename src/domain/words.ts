/** Text shared by the app and the server's messages. */

/** "1 item" or "3 items". */
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Whether two names would be taken for the same one: capitals make no difference, accents do. */
export const sameName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

/** The payee of the transaction an account starts with, and what its category is called when it's owed. */
export const STARTING_BALANCE = "Starting balance";

/** Whether a payee is the one starting balances have, here or in YNAB, which writes "Starting Balance". */
export const isStartingBalance = (payee: string | null) => payee?.toLowerCase() === STARTING_BALANCE.toLowerCase();

/** Why a plan that follows YNAB can't do something yet (technical design §10.6). */
export const waitsForYnab = (planName: string, what: string) =>
  `${planName} follows YNAB, so ${what}. Stop following YNAB first, under Settings, Import from YNAB.`;

/** What waits for `waitsForYnab` when linking a bank, and when importing a bank file. */
export const BANK_WAITS = "its transactions come from there and not from a bank";
export const FILE_WAITS = "its transactions come from there and not from a file";
