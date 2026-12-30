import { sameName } from "../../domain/words";

/**
 * What to call the new account for a bank account. Two banks can each have a "Chequing", and a plan's accounts have
 * different names, so when the bank's name is taken its last digits follow it, or else a number.
 */
export function bankAccountName(bank: { name: string; mask: string | null }, taken: readonly string[]): string {
  const free = (name: string) => !taken.some((other) => sameName(other, name));
  if (free(bank.name)) return bank.name;
  const withMask = bank.mask ? `${bank.name} ${bank.mask}` : bank.name;
  if (free(withMask)) return withMask;
  let n = 2;
  while (!free(`${withMask} (${n})`)) n++;
  return `${withMask} (${n})`;
}

/** The same for several bank accounts at once, by `connectionAccountId`: their names differ from each other too. */
export function bankAccountNames(
  banks: readonly { connectionAccountId: string; name: string; mask: string | null }[],
  taken: readonly string[],
): Map<string, string> {
  const names = new Map<string, string>();
  for (const bank of banks) names.set(bank.connectionAccountId, bankAccountName(bank, [...taken, ...names.values()]));
  return names;
}
