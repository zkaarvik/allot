/**
 * A household's settings, shared by the Worker and the client: the country whose banks are offered
 * when linking, and the time zone where "today" is decided (technical design §6.1, §9.4).
 */

/**
 * The countries Plaid serves (its `country_codes`, ISO 3166-1 alpha-2). Written lower case so no code
 * reads as a word ("NO" for Norway), then upper-cased.
 */
export const BANK_COUNTRIES: readonly string[] = "ca us gb ie fr es nl de it pl dk no se ee lt lv pt be at fi".toUpperCase().split(" ");
export type BankCountry = string;

export const DEFAULT_BANK_COUNTRY: BankCountry = "CA";

export function isBankCountry(value: string): value is BankCountry {
  return (BANK_COUNTRIES as readonly string[]).includes(value);
}
