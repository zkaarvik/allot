import { useState } from "react";
import type { Month } from "../../domain/months";
import { monthName } from "../../domain/months";
import { useMonthNotes } from "../lib/manage";
import { useThisMonth } from "../lib/thisMonth";
import { Panel } from "../ui/Panel";

/** A note for the month (product plan §5.1), saved when the field loses focus. Keyed by month by its parent. */
export function MonthNotes({ planId, month, notes }: { planId: string; month: Month; notes: string }) {
  const today = useThisMonth();
  const [text, setText] = useState(notes);
  const [saved, setSaved] = useState(notes);
  const write = useMonthNotes(planId, month);
  const id = `notes-${month}`;

  // The saved note changed elsewhere (undo, another person): show it unless something is being typed.
  if (notes !== saved && text === saved) {
    setSaved(notes);
    setText(notes);
  }

  function save() {
    if (text.trim() === saved.trim()) return;
    setSaved(text.trim());
    write.run(text).catch(() => setSaved(saved));
  }

  return (
    <Panel className="py-4">
      <label htmlFor={id} className="mb-2 block font-display text-subtitle font-bold">
        Notes for {monthName(month, today)}
      </label>
      <textarea
        id={id}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        maxLength={2000}
        rows={text ? Math.min(8, Math.max(3, text.split("\n").length + 1)) : 2}
        placeholder="Plans for the month, such as the car insurance renewing on the 20th."
        className="w-full resize-y rounded-tab border-2 border-transparent bg-raised px-3 py-2 text-base sm:text-[0.875rem] text-ink outline-none placeholder:text-slate focus:border-ink"
      />
    </Panel>
  );
}

/** The notes' place while the month loads: nothing can be typed until what's there is known. */
export function MonthNotesLoading({ month }: { month: Month }) {
  const today = useThisMonth();
  return (
    <Panel aria-busy="true" className="py-4">
      <p className="mb-2 font-display text-subtitle font-bold">Notes for {monthName(month, today)}</p>
      {/* As tall as the field with nothing in it. */}
      <div aria-hidden="true" className="mb-1.5 h-[calc(2lh+20px)] rounded-tab bg-raised text-base sm:text-[0.875rem]" />
    </Panel>
  );
}
