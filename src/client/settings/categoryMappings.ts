/**
 * How a plan's categories map to the household's shared ones (technical design §11), as Settings shows
 * them: one row for each shared category, with the plan's own categories in it and the one settling up
 * goes to. Pure.
 */
import { bestMatch, guessTarget, likelyShared, plainCategoryName } from "../../domain/categoryMatch";

interface Named {
  id: string;
  name: string;
}

export interface Mappings {
  /** Own category to the shared category it counts in. Null or left out when it isn't shared. */
  counts: Record<string, string | null>;
  /** Shared category to the own category settling up goes to. Null or left out when none is chosen. */
  settles: Record<string, string | null>;
}

interface SavedMapping {
  planId: string;
  kind: "import" | "settlement";
  categoryId: string;
  sharedCategoryId: string;
}

/** The plan's saved mappings, without those to categories that are gone. */
export function savedMappings(all: readonly SavedMapping[], planId: string, own: readonly Named[]): Mappings {
  const ids = new Set(own.map((c) => c.id));
  const mine = all.filter((m) => m.planId === planId && ids.has(m.categoryId));
  return {
    counts: Object.fromEntries(mine.filter((m) => m.kind === "import").map((m) => [m.categoryId, m.sharedCategoryId])),
    settles: Object.fromEntries(
      mine.filter((m) => m.kind === "settlement").map((m) => [m.sharedCategoryId, m.categoryId]),
    ),
  };
}

export const ownIn = <T extends Named>(m: Mappings, sharedId: string, own: readonly T[]): T[] =>
  own.filter((c) => m.counts[c.id] === sharedId);

/** Where settling up goes: the one chosen, or the only category in it, as the Worker works it out. Null when it has to be chosen. */
export function settleTarget<T extends Named>(m: Mappings, sharedId: string, own: readonly T[]): T | null {
  const chosen = m.settles[sharedId];
  if (chosen) return own.find((c) => c.id === chosen) ?? null;
  const inIt = ownIn(m, sharedId, own);
  return inIt.length === 1 ? (inIt[0] ?? null) : null;
}

const differs = (from: Record<string, string | null>, to: Record<string, string | null>) =>
  [...new Set([...Object.keys(from), ...Object.keys(to)])].filter((k) => (from[k] ?? null) !== (to[k] ?? null));

/** What saving sends: only what's different from what's saved. */
export function changes(saved: Mappings, now: Mappings) {
  return {
    import: differs(saved.counts, now.counts).map((categoryId) => ({
      categoryId,
      sharedCategoryId: now.counts[categoryId] ?? null,
    })),
    settlement: differs(saved.settles, now.settles).map((sharedCategoryId) => ({
      sharedCategoryId,
      categoryId: now.settles[sharedCategoryId] ?? null,
    })),
  };
}

/** Fills in what name matching can settle, leaving every choice already made. */
export function suggest(m: Mappings, own: Named[], shared: Named[]): Mappings {
  const counts = { ...m.counts };
  for (const category of own) {
    if (counts[category.id]) continue;
    const match = bestMatch(category.name, shared);
    if (match) counts[category.id] = match.id;
  }
  const settles = { ...m.settles };
  for (const category of shared) {
    if (settleTarget({ counts, settles }, category.id, own)) continue;
    const match = guessTarget(category, own, new Set(ownIn({ counts, settles }, category.id, own).map((c) => c.id)));
    if (match) settles[category.id] = match.id;
  }
  return { counts, settles };
}

/** The shared categories to start with, from the ones in the plan that couples usually split: each one's name, and the own categories it came from. */
export function startingCategories(own: readonly Named[]): { name: string; from: string[] }[] {
  const likely = likelyShared([...own]);
  const starting: { name: string; from: string[] }[] = [];
  for (const category of own) {
    const name = plainCategoryName(category.name);
    if (!likely.has(category.id) || !name) continue;
    // Names that differ only in case are one shared category, as the Worker has it.
    const same = starting.find((c) => sameName(c.name, name));
    if (same) same.from.push(category.id);
    else starting.push({ name, from: [category.id] });
  }
  return starting;
}

const sameName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

/** Matches the categories a start came from to the shared ones made from them. */
export function matchStarting(starting: ReturnType<typeof startingCategories>, made: readonly Named[]) {
  return starting.flatMap(({ name, from }) => {
    const shared = made.find((c) => sameName(c.name, name));
    return shared ? from.map((categoryId) => ({ categoryId, sharedCategoryId: shared.id })) : [];
  });
}
