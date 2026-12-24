/**
 * Suggests shared-category mappings by matching names (product plan §6.3, technical design §11), taken
 * from Evenly. Pure. Category names often carry emoji ("🛒 Groceries") and plurals vary, so names are
 * compared as sets of normalized words. A suggestion is only made when exactly one candidate fits;
 * ambiguous names are left for the person to choose.
 */

const STOPWORDS = new Set(["and", "the", "of", "for", "my", "our", "a"]);

function singular(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

/** "🛒 Groceries & Household" → ["grocery", "household"] */
export function nameWords(name: string): string[] {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !STOPWORDS.has(w))
    .map(singular);
}

/**
 * A category name without its leading emoji or symbols, for a shared category made from it:
 * "🛒 Groceries" → "Groceries". Whitespace runs become one space. Empty if nothing's left.
 */
export function plainCategoryName(name: string): string {
  return name
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

const key = (words: string[]) => [...words].sort().join(" ");
const within = (a: string[], b: string[]) => a.length > 0 && a.every((w) => b.includes(w));

interface Named {
  id: string;
  name: string;
}

/**
 * The one candidate whose name matches `name`: an exact word match first, else the only
 * candidate whose words contain, or are contained in, `name`'s words.
 */
export function bestMatch<T extends Named>(name: string, candidates: T[]): T | null {
  const words = nameWords(name);
  if (words.length === 0) return null;
  const k = key(words);
  const exact = candidates.filter((c) => key(nameWords(c.name)) === k);
  if (exact.length > 0) return exact.length === 1 ? (exact[0] ?? null) : null;
  const partial = candidates.filter((c) => {
    const cw = nameWords(c.name);
    return within(cw, words) || within(words, cw);
  });
  return partial.length === 1 ? (partial[0] ?? null) : null;
}

/**
 * The settlement category to suggest for a shared category. The plan's own categories already mapped
 * into it come first (they nearly always settle back to the same place): the only one, or the one
 * whose name matches. With none, any `pickable` category whose name matches.
 */
export function guessTarget<T extends Named>(shared: Named, pickable: T[], importsInto: ReadonlySet<string>): T | null {
  const fed = pickable.filter((c) => importsInto.has(c.id));
  if (fed.length === 1) return fed[0] ?? null;
  if (fed.length > 1) return bestMatch(shared.name, fed);
  return bestMatch(shared.name, pickable);
}

/**
 * Categories couples usually split, matched against a plan's own names to suggest them when shared
 * categories are first set up. Personal ones (health, clothing, a phone of your own) stay off: easier to tick one
 * than to notice one that shouldn't be shared.
 */
export const LIKELY_SHARED = [
  "Rent",
  "Mortgage",
  "Utilities",
  "Electric",
  "Water",
  "Internet",
  "Groceries",
  "Dining out",
  "Household",
];

/** The ids of `candidates` that match a LIKELY_SHARED name, each found as bestMatch finds a mapping. */
export function likelyShared<T extends Named>(candidates: T[]): Set<string> {
  const ids = new Set<string>();
  for (const name of LIKELY_SHARED) {
    const m = bestMatch(name, candidates);
    if (m) ids.add(m.id);
  }
  return ids;
}
