/**
 * What's typed into a register's search (product plan §5.3), split into words. A transaction matches
 * when every word is somewhere in its text: the payee, the bank's text, a memo or a category. A word
 * that's an amount also matches the transaction's amount, or one line of a split.
 */
import { type CurrencyCode, fromDecimal, minorUnits } from "./money";

/** The longest search, and the most words looked for; more are passed over. */
export const SEARCH_MAX = 100;
const WORDS_MAX = 8;

/** The "category" that stands for transactions with none yet, in the category filter. */
export const NEEDS_CATEGORY = "none";

export interface SearchWord {
  text: string;
  /** The amounts it matches, in minor units, whatever their direction; null when it isn't an amount. */
  amount: { from: number; to: number } | null;
}

export function searchWords(search: string, currency: CurrencyCode): SearchWord[] {
  return search
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, WORDS_MAX)
    .map((text) => ({ text, amount: amountOf(text, currency) }));
}

/**
 * The ways a word may be written where only A to Z change case, as in SQLite's `lower`: "café" also as
 * "cafÉ", what it makes of "CAFÉ", and "école" also as "École". One for a word with no other letters.
 */
export function caseVariants(word: string): string[] {
  const plain = (text: string) => text.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
  const lower = word.toLowerCase();
  const [first = "", ...rest] = lower;
  return [...new Set([lower, word.toUpperCase(), first.toUpperCase() + rest.join("")].map(plain))];
}

/** "42.17" and "$42.17" are that amount; "42" is $42.00 to $42.99, for when only the dollars are remembered. */
function amountOf(text: string, currency: CurrencyCode): SearchWord["amount"] {
  const digits = text.replace(/^[+\-−–]?\p{Sc}?/u, "");
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(digits)) return null;
  const from = fromDecimal(Number(digits.replaceAll(",", "")), currency);
  if (from === null) return null;
  return { from, to: digits.includes(".") ? from : from + 10 ** minorUnits(currency) - 1 };
}
