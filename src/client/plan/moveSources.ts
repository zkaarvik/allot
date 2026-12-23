import type { Cents } from "../../domain/money";

/**
 * Where money can come from, most useful first: what has the whole amount, then what has some of it, then
 * what has nothing to give. Each part keeps the plan's order.
 */
export function sourcesFirst<T extends { available: Cents }>(options: readonly T[], amount: Cents): T[] {
  const rank = ({ available }: T) => (available <= 0 ? 2 : available >= amount ? 0 : 1);
  return [...options].sort((a, b) => rank(a) - rank(b));
}
