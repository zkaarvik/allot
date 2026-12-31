/** Text shared by the app and the server's messages. */

/** "1 item" or "3 items". */
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The payee of the transaction an account starts with, and what its category is called when it's owed. */
export const STARTING_BALANCE = "Starting balance";

/** Whether a payee is the one starting balances have, here or in YNAB, which writes "Starting Balance". */
export const isStartingBalance = (payee: string | null) => payee?.toLowerCase() === STARTING_BALANCE.toLowerCase();
