/**
 * Reads an amount typed into a money field (product plan §5.1: fields accept math).
 *
 * - "250", "$1,250.50", "−12" set the amount.
 * - A leading operator works on the current amount: "+50" adds $50, "-20" takes off $20, "*2" doubles
 *   it, "/2" halves it.
 * - Expressions: "120 - 15.50", "3 * 40 + 10", with brackets.
 * - A comma separates thousands ("1,250"), or marks the cents when fewer than three digits end the number
 *   after it ("12,5", "1.250,50"). A comma anywhere else ("12,3456") makes it not an amount.
 *
 * Returns whole minor units of `currency` (cents for CAD, yen for JPY), rounded half away from zero, or
 * null when the text isn't an amount, is one too large or too small to keep, or is a number with decimals in a
 * currency that has none. A plain parser, never `eval`.
 */
import { currencyName } from "./currency";
import { AMOUNT_MAX } from "./limits";
import { type Cents, type CurrencyCode, amountText, fromDecimal, minorUnits } from "./money";

export function parseAmount(text: string, current: Cents, currency: CurrencyCode): Cents | null {
  const value = evaluate(text, current, currency);
  if (value === null || hasUnusableDecimals(text, currency) || isTooSmall(text, currency)) return null;
  const amount = fromDecimal(value, currency);
  return amount === null || Math.abs(amount) > AMOUNT_MAX ? null : amount;
}

/** What's wrong with text `parseAmount` gave null for. */
export function notAnAmount(text: string, current: Cents, currency: CurrencyCode): string {
  const problem =
    evaluate(text, current, currency) === null
      ? "isn't an amount"
      : hasUnusableDecimals(text, currency)
        ? `isn't an amount: ${currencyName(currency)} has no decimals`
        : isTooSmall(text, currency)
          ? "is too small"
          : "is too large";
  return `"${text.trim()}" ${problem}.`;
}

/**
 * Whether the text is one number, with or without a sign, that isn't zero but would be kept as zero, such as "0.001"
 * in CAD. Sums aren't checked: they can come to zero with a tiny remainder.
 */
function isTooSmall(text: string, currency: CurrencyCode): boolean {
  const value = singleNumber(text, currency);
  return value !== null && value !== 0 && fromDecimal(value, currency) === 0;
}

/**
 * Whether the text is one number, with or without a sign, that has decimals in a currency with none, such as "1500.50"
 * in JPY. "1500.00" is a whole amount. Sums aren't checked: they're rounded, as "10/3" is.
 */
function hasUnusableDecimals(text: string, currency: CurrencyCode): boolean {
  const value = singleNumber(text, currency);
  return value !== null && minorUnits(currency) === 0 && !Number.isInteger(value);
}

/** The text's number without its sign, or null when it isn't one number, such as a sum. */
function singleNumber(text: string, currency: CurrencyCode): number | null {
  return readNumber(withPlainSigns(text).replace(/^[+-]/, ""), currency);
}

/** The text without spaces and currency symbols, and with its signs as they're typed on a keyboard. */
function withPlainSigns(text: string): string {
  return text
    .replace(/[\s\p{Sc}]/gu, "")
    .replace(/[−–]/g, "-")
    .replace(/×/g, "*")
    .replace(/÷/g, "/");
}

/** What the text comes to, however large, or null when it isn't an amount. */
function evaluate(text: string, current: Cents, currency: CurrencyCode): number | null {
  // "2 3" is a typo, not 23.
  if (/[\d.,]\s+[\d.,]/.test(text)) return null;
  const source = withPlainSigns(text);
  if (source === "") return null;

  // A leading +, * or / changes the current amount. A leading "-" takes off the current amount too,
  // except in a field holding $0.00, where "-20" means −$20.00.
  const relative = /^[+*/]/.test(source) || (source.startsWith("-") && current !== 0);
  const tokens = tokenize(relative ? `${amountText(current, currency)}${source}` : source, currency);
  if (!tokens) return null;

  let index = 0;
  const peek = () => tokens[index];
  const take = () => tokens[index++];

  function expression(): number | null {
    let value = term();
    while (value !== null && (peek() === "+" || peek() === "-")) {
      const op = take();
      const right = term();
      if (right === null) return null;
      value = op === "+" ? value + right : value - right;
    }
    return value;
  }
  function term(): number | null {
    let value = factor();
    while (value !== null && (peek() === "*" || peek() === "/")) {
      const op = take();
      const right = factor();
      if (right === null) return null;
      if (op === "/" && right === 0) return null;
      value = op === "*" ? value * right : value / right;
    }
    return value;
  }
  function factor(): number | null {
    const token = take();
    if (token === "-") {
      const inner = factor();
      return inner === null ? null : -inner;
    }
    if (token === "(") {
      const inner = expression();
      return take() === ")" ? inner : null;
    }
    return typeof token === "number" ? token : null;
  }

  const result = expression();
  return index === tokens.length ? result : null;
}

type Token = number | "+" | "-" | "*" | "/" | "(" | ")";

function tokenize(source: string, currency: CurrencyCode): Token[] | null {
  const tokens: Token[] = [];
  const pattern = /([\d.,]+)|([+\-*/()])/y;
  while (pattern.lastIndex < source.length) {
    const match = pattern.exec(source);
    if (!match) return null;
    if (match[1] === undefined) tokens.push(match[2] as Token);
    else {
      const number = readNumber(match[1], currency);
      if (number === null) return null;
      tokens.push(number);
    }
  }
  return tokens;
}

/** One number, or null when its commas and points aren't where a number has them. */
function readNumber(text: string, currency: CurrencyCode): number | null {
  const plain = plainNumber(text, currency);
  return plain === null ? null : Number(plain);
}

/**
 * One number's digits, with its commas and points, written plainly: "1,250.50" and "1.250,50" as "1250.50". Null when
 * they aren't where a number has them. The register's search reads amounts with it too.
 */
export function plainNumber(text: string, currency: CurrencyCode): string | null {
  if (/^(\d+|[1-9]\d{0,2}(,\d{3})+)(\.\d*)?$|^\.\d+$/.test(text)) return text.replaceAll(",", "");
  // A decimal comma, for a currency with decimals: "12,5" yen is more likely a slip than 12.5.
  if (minorUnits(currency) > 0 && /^(\d+|[1-9]\d{0,2}(\.\d{3})+),\d{0,2}$|^,\d{1,2}$/.test(text))
    return text.replaceAll(".", "").replace(",", ".");
  return null;
}
