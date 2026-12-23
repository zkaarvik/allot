import { parseYnabExport, type YnabPlan } from "../../domain/ynab/schema";

/** A plan or file that isn't what the import expects, with where it differs. */
export class Unreadable extends Error {
  constructor(
    name: string,
    readonly problems: string[],
  ) {
    super(`Allot couldn't read ${name} as a YNAB plan:`);
  }
}

/** YNAB's answer, or a file of it, as a plan. */
export function readYnabPlan(text: string, name: string): YnabPlan {
  const parsed = parseYnabExport(text);
  if (!parsed.ok) throw new Unreadable(name, parsed.problems);
  return parsed.plan;
}
