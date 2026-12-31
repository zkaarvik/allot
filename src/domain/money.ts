/**
 * Money is an integer number of the currency's minor unit everywhere (technical design §6.5): cents
 * for CAD and USD, whole yen for JPY, fils (thousandths) for BHD. This module owns the `Cents` type and
 * every conversion to and from text, so nothing else does money arithmetic with `/` or `*`.
 *
 * A plan has one currency (`plans.currency`, ISO 4217), chosen when it's made and fixed once it holds
 * money; every amount in it is in that currency's minor unit. Allot never converts between currencies.
 */

declare const centsBrand: unique symbol;

/**
 * A whole number of the plan currency's minor unit, called cents because for most currencies that's
 * what it is. The brand stops plain numbers from being mixed in by accident.
 */
export type Cents = number & { readonly [centsBrand]: true };

/** Marks a whole number of minor units as `Cents`. Throws for fractions and unsafe integers. */
export function cents(value: number): Cents {
  if (!Number.isSafeInteger(value)) throw new RangeError(`An amount must be a whole number of cents, not ${value}.`);
  return value as Cents;
}

/** An amount with its sign changed. Zero stays 0, never the negative zero that `-` gives. */
export function negate(amount: Cents): Cents {
  return cents(0 - amount);
}

/** The true minus sign (U+2212), which lines up with the plus sign and the digits. */
export const MINUS = "−";

/** An ISO 4217 code, such as "CAD". */
export type CurrencyCode = string;

/**
 * Currencies whose minor unit isn't a hundredth, from ISO 4217's list. Kept here rather than read from
 * `Intl`, because stored amounts depend on it: a browser or runtime with newer locale data must never
 * read the same stored number as a different amount.
 */
const MINOR_UNITS: Record<string, number> = {
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  UYI: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
  CLF: 4,
  UYW: 4,
};

/** Codes ISO 4217 lists that aren't money a plan could be kept in: metals, funds, testing, "no currency". */
const NOT_MONEY = new Set(["XAG", "XAU", "XBA", "XBB", "XBC", "XBD", "XDR", "XPD", "XPT", "XSU", "XTS", "XUA", "XXX"]);

/**
 * The currencies in use, from ISO 4217's list, for the picker. Kept here because `Intl` lists retired ones too,
 * such as the Croatian kuna, and can leave out new ones, such as Sierra Leone's leone. Which depends on the browser.
 */
const IN_USE = new Set(
  `
  AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF
  CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD
  HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL
  LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP
  PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT
  TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW ZWG
`
    .trim()
    .split(/\s+/),
);

/** How many digits the currency's minor unit has: 2 for CAD, 0 for JPY, 3 for BHD. */
export function minorUnits(currency: CurrencyCode): number {
  return MINOR_UNITS[currency] ?? 2;
}

let known: Set<string> | null = null;

/**
 * True for an ISO 4217 code a plan can be kept in ("CAD", "JPY"); false for "XAU" or "ABC". Retired ones
 * ("HRK") are true, so an old YNAB plan in one can still be imported.
 */
export function isPlanCurrency(code: string): boolean {
  if (IN_USE.has(code)) return true;
  if (!/^[A-Z]{3}$/.test(code) || NOT_MONEY.has(code)) return false;
  known ??= new Set(Intl.supportedValuesOf("currency"));
  return known.has(code);
}

/** The currencies to choose from for a plan: those in use. */
export function planCurrencies(): CurrencyCode[] {
  return [...IN_USE];
}

const formats = new Map<string, Intl.NumberFormat>();

function formatFor(currency: CurrencyCode): Intl.NumberFormat {
  let format = formats.get(currency);
  if (!format) {
    const digits = minorUnits(currency);
    // English with Canadian conventions (product plan §3.2), and the currency's own narrow symbol: "$" for
    // CAD and USD alike, "¥" for JPY, "€" for EUR. A plan has one currency, so "US$" would only be noise.
    format = new Intl.NumberFormat("en-CA", {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    formats.set(currency, format);
  }
  return format;
}

/** A non-negative whole number of minor units as an exact decimal string: 123456 → "1234.56" for CAD. */
function decimal(magnitude: number, digits: number): string {
  if (digits === 0) return String(magnitude);
  const text = String(magnitude).padStart(digits + 1, "0");
  return `${text.slice(0, -digits)}.${text.slice(-digits)}`;
}

export interface FormatMoneyOptions {
  /** "negative" (the default) marks only amounts below zero; "always" also puts + on amounts above zero. */
  sign?: "negative" | "always";
}

/**
 * Formats an amount in the plan's currency: "$1,234.56", "−$38.42", or "+$1,500.00" with
 * `sign: "always"` for CAD; "¥1,235" for JPY.
 */
export function formatMoney(
  amount: Cents,
  currency: CurrencyCode,
  { sign = "negative" }: FormatMoneyOptions = {},
): string {
  // A decimal string, so the digits are exact at any size (Intl reads it without going through a float).
  const text = formatFor(currency).format(decimal(Math.abs(amount), minorUnits(currency)) as Intl.StringNumericLiteral);
  if (amount < 0) return MINUS + text;
  if (amount > 0 && sign === "always") return "+" + text;
  return text;
}

/**
 * An amount as plain digits for a field to edit, with no symbol or grouping: "1234.56" or "-12.50" for
 * CAD, "1235" for JPY.
 */
export function amountText(amount: Cents, currency: CurrencyCode): string {
  const text = decimal(Math.abs(amount), minorUnits(currency));
  return amount < 0 ? `-${text}` : text;
}

/**
 * A decimal amount from outside (Plaid's dollars, a typed sum) in minor units, rounded half away from
 * zero: 12.345 CAD → 1235, 1234.5 JPY → 1235. Null when it isn't a finite, safe amount.
 */
export function fromDecimal(value: number, currency: CurrencyCode): Cents | null {
  if (!Number.isFinite(value)) return null;
  const rounded = Math.sign(value) * Math.round(Math.abs(value) * 10 ** minorUnits(currency));
  if (!Number.isSafeInteger(rounded)) return null;
  return cents(rounded === 0 ? 0 : rounded);
}
