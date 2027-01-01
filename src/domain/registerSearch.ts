/**
 * What's typed into a register's search (product plan §5.3), split into words. A transaction matches
 * when every word is somewhere in its text: the payee, the bank's text, a memo or a category. A word
 * that's an amount also matches the transaction's amount, or one line of a split. Capitals and accents
 * make no difference.
 */
import { plainNumber } from "./amountInput";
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

/** A currency symbol typed with a space between it and its amount, as in "62,18 $" or "-$ 62.18". */
const LONE_SYMBOL = /^[+\-−–]?\p{Sc}$/u;

/** The words of a search. A currency symbol on its own beside an amount is passed over, as in an amount field. */
export function searchWords(search: string, currency: CurrencyCode): SearchWord[] {
  const typed = search.trim().split(/\s+/).filter(Boolean);
  const isAmount = (word: string | undefined) => word !== undefined && amountOf(word, currency) !== null;
  return typed
    .filter((word, i) => !(LONE_SYMBOL.test(word) && (isAmount(typed[i - 1]) || isAmount(typed[i + 1]))))
    .slice(0, WORDS_MAX)
    .map((text) => ({ text, amount: amountOf(text, currency) }));
}

/**
 * The ways a word may be written where only A to Z change case, as in SQLite's `lower`: "æther" also as
 * "Æther", and "smørrebrød" also as "smØrrebrØd", what it makes of "SMØRREBRØD". One for a word with no other letters.
 */
export function caseVariants(word: string): string[] {
  const plain = (text: string) => text.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
  const lower = word.toLowerCase();
  const [first = "", ...rest] = lower;
  return [...new Set([lower, word.toUpperCase(), first.toUpperCase() + rest.join("")].map(plain))];
}

/** Each accented letter of European languages, À to ſ, in both cases, with its plain small letter: "É" with "e". */
const PLAIN_LETTERS = new Map(
  Array.from({ length: 0x180 - 0xc0 }, (_, i) => String.fromCodePoint(0xc0 + i)).flatMap((letter) => {
    // The ones that aren't a letter with an accent, such as "ø", are left out.
    const [plain = "", accent] = letter.normalize("NFD");
    return accent ? [[letter, plain.toLowerCase()] as const] : [];
  }),
);

/** A word with its accents taken off: "Café" as "Cafe". Other letters stay as they are. */
export function withoutAccents(word: string): string {
  return word.normalize("NFC").replace(/[À-ſ]/g, (letter) => {
    const plain = PLAIN_LETTERS.get(letter);
    if (!plain) return letter;
    return letter === letter.toLowerCase() ? plain : plain.toUpperCase();
  });
}

/** The accented letters that stand for a letter of this word, which has none itself, each with that letter. */
export function accentsFor(word: string): (readonly [accented: string, plain: string])[] {
  const letters = new Set(word.toLowerCase());
  return [...PLAIN_LETTERS].filter(([, plain]) => letters.has(plain));
}

/**
 * "42.17", "$42.17" and "42,17" are that amount, read as in an amount field but without the math; "42" is $42.00 to
 * $42.99, for when only the dollars are remembered.
 */
function amountOf(text: string, currency: CurrencyCode): SearchWord["amount"] {
  const number = plainNumber(text.replace(/^[+\-−–]?\p{Sc}?|\p{Sc}$/gu, ""), currency);
  if (number === null) return null;
  const from = fromDecimal(Number(number), currency);
  if (from === null) return null;
  return { from, to: /\.\d/.test(number) ? from : from + 10 ** minorUnits(currency) - 1 };
}
