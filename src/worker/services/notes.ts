/** A note for each month of a plan (product plan §5.1). */
import { and, eq } from "drizzle-orm";
import { NOTES_MAX } from "../../domain/limits";
import { isMonth, type Month, monthLabel } from "../../domain/months";
import * as s from "../../db/schema";
import { created, deleted, type RowChange, updated } from "./changes";
import { invalid } from "./errors";
import { stamp } from "./lookups";
import { runWrite, type WriteContext } from "./write";

/** Sets the month's note. Empty text removes it. */
export function setMonthNotes(ctx: WriteContext, input: { month: Month; notes: string }) {
  return runWrite(ctx, async ({ db, plan, now }) => {
    if (!isMonth(input.month)) throw invalid("month_invalid", `A month must look like 2026-12, not "${input.month}".`);
    const notes = input.notes.trim();
    if (notes.length > NOTES_MAX) throw invalid("notes_too_long", `Keep the notes under ${NOTES_MAX} characters.`);
    const before = await db.query.monthNotes.findFirst({
      where: and(eq(s.monthNotes.planId, plan.id), eq(s.monthNotes.month, input.month)),
    });
    let change: RowChange | null = null;
    if (!before && notes)
      change = created("month_notes", { planId: plan.id, month: input.month, notes, ...stamp(now) });
    else if (before && !notes) change = deleted("month_notes", before);
    else if (before && notes !== before.notes)
      change = updated("month_notes", before, { ...before, notes, updatedAt: now });
    const label = monthLabel(input.month);
    return {
      value: { notes },
      changes: change ? [change] : [],
      action: "month.notes",
      summary: notes ? `Changed the notes for ${label}` : `Removed the notes for ${label}`,
    };
  });
}
