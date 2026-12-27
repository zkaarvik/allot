/**
 * Saving a form over a transaction that changed while the form was open (technical design §6.4). The form
 * sends what it opened with as well as what it holds now, so only what was changed in it is saved.
 */
import { conflict } from "./errors";

/** Puts a form's fields together with the saved ones, noting those that changed in both to different values. */
export function mergeFields() {
  const clashes = new Set<string>();
  return {
    /** The value to save. `name` is what the field is called if it has to be refused. */
    field: <T>(name: string, opened: T, now: T, form: T, same: (a: T, b: T) => boolean = Object.is): T => {
      if (same(form, opened) || same(form, now)) return now;
      if (!same(now, opened)) clashes.add(name);
      return form;
    },
    /** Refuses the save when a field changed in both, rather than choosing between them. */
    refuseClashes: (noun: "transaction" | "transfer") => {
      if (clashes.size === 0) return;
      const names = new Intl.ListFormat("en-CA").format(clashes);
      throw conflict(
        "changed_meanwhile",
        `This ${noun}'s ${names} changed after you opened it. Close the ${noun} and open it again to see what changed.`,
      );
    },
  };
}
