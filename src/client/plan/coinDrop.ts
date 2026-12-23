import { useState } from "react";
import type { MonthView } from "../lib/plan";

/** What the coin drop watches: one plan's month, the money waiting in it, and the total assigned. */
export interface Watched {
  /** The plan and month, so opening another one isn't mistaken for a change. */
  key: string;
  waiting: number;
  assigned: number;
}

/**
 * Whether a change gave the last dollar a job. Waiting for a job can also reach $0.00 because income
 * went down, or because too much was assigned and some was taken back; neither counts.
 */
export function lastDollarAssigned(before: Watched, after: Watched): boolean {
  return before.key === after.key && before.waiting > 0 && after.waiting === 0 && after.assigned > before.assigned;
}

/** Whether the coin should be dropping now, and what to call when it has (product plan §5.1). */
export function useCoinDrop(planId: string, view: MonthView): { dropping: boolean; onDropped: () => void } {
  const now: Watched = {
    key: `${planId}/${view.month}`,
    waiting: view.waiting,
    assigned: view.groups.reduce((sum, g) => sum + g.categories.reduce((t, c) => t + c.assigned, 0), 0),
  };
  const [seen, setSeen] = useState({ ...now, dropping: false });
  // Compared while rendering, so the coin is already in place when $0.00 first shows.
  if (seen.key !== now.key || seen.waiting !== now.waiting || seen.assigned !== now.assigned) {
    const still = seen.dropping && seen.key === now.key && now.waiting === 0;
    // Left out under reduced motion, where the animation wouldn't run, so would never say it ended.
    const starts = lastDollarAssigned(seen, now) && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    setSeen({ ...now, dropping: still || starts });
  }
  return { dropping: seen.dropping, onDropped: () => setSeen((s) => ({ ...s, dropping: false })) };
}
