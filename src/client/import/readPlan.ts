/** Reads a YNAB plan, from YNAB or a saved file, and checks that it's what the import expects. */
import { parseYnabExport, type YnabPlan } from "../../domain/ynab/schema";
import { type ReadProgress, ynabPlanText } from "./ynabApi";

/** A plan or file that isn't what the import expects, with where it differs. */
export class Unreadable extends Error {
  constructor(
    name: string,
    readonly problems: string[],
  ) {
    super(`${name} isn't in the form Allot expects from YNAB.`);
  }
}

/** A plan, with YNAB's count of the changes to it: the lower of two is the older. */
export interface ReadPlan {
  plan: YnabPlan;
  serverKnowledge: number;
}

/** A plan the token can read, or a file of one. */
export type PlanFrom = { id: string; name: string } | File;

export async function readPlanFrom(
  from: PlanFrom,
  token: string,
  signal: AbortSignal,
  onProgress: (progress: ReadProgress) => void,
): Promise<ReadPlan> {
  const text = from instanceof File ? await from.text() : await ynabPlanText(token, from.id, { signal, onProgress });
  onProgress({ stage: "checking" });
  // Checking holds up the page, so this lets it show that first.
  await new Promise((resolve) => setTimeout(resolve));
  signal.throwIfAborted();
  return readYnabPlan(text, from.name);
}

/** YNAB's answer, or a file of it, as a plan. */
function readYnabPlan(text: string, name: string): ReadPlan {
  const parsed = parseYnabExport(text);
  if (!parsed.ok) throw new Unreadable(name, parsed.problems);
  return { plan: parsed.plan, serverKnowledge: parsed.serverKnowledge };
}
