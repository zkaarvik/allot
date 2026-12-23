/**
 * Currencies, for the one rule Allot has about them in v1: a plan is in one currency (CAD for us), and a
 * bank account in another can't feed it (product plan §11, multi-currency is not in v1). Allot never
 * converts. Shared by the Worker and the client.
 */

const NAMES: Record<string, string> = {
  CAD: "Canadian dollars",
  USD: "U.S. dollars",
  EUR: "euros",
  GBP: "British pounds",
  MXN: "Mexican pesos",
  JPY: "Japanese yen",
  AUD: "Australian dollars",
  XXX: "no standard currency",
};

/** "U.S. dollars"; a code Allot doesn't name stays the code, "CHF". */
export function currencyName(code: string): string {
  return NAMES[code] ?? code;
}

/**
 * The bank's currency when it isn't the plan's, else null. A bank that doesn't say is taken to be in
 * the plan's currency.
 */
export function otherCurrency(bankCurrency: string | null | undefined, planCurrency: string): string | null {
  return bankCurrency && bankCurrency !== planCurrency ? bankCurrency : null;
}
