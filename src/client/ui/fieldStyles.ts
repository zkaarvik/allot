/** How fields look, and the lists that open from them. */
import { cx } from "./cx";

export const labelClass = "text-small font-semibold text-slate";
const inputBase =
  "w-full min-w-0 bg-raised text-ink outline-none placeholder:text-slate focus:border-ink data-invalid:border-brick disabled:opacity-60";
export const inputClass = `${inputBase} border-2 border-transparent h-11 rounded-control px-3 sm:h-9`;
/** Fields inside a register row: shorter, with less padding, and outlined, since a row has nothing else to show where each one is. */
export const compactInputClass = `${inputBase} border border-edge-strong focus:inset-ring focus:inset-ring-ink h-8 rounded-tab px-2 text-[0.875rem] sm:text-body`;
/** A choice in a row of filters: as wide as what it says, which names it, so its label is only for screen readers. On a phone it fills its place and is as tall as other fields. */
export const slimInputClass =
  "h-11 rounded-control border-2 bg-raised px-3 text-ink max-sm:w-full max-sm:min-w-0 sm:h-8 sm:max-w-[220px] sm:rounded-tab sm:px-2 sm:text-small outline-none data-focus-visible:border-ink focus:border-ink";
export const popoverClass =
  "w-(--trigger-width) min-w-[220px] rounded-control bg-chalk p-1 text-ink shadow-pop outline-none data-entering:animate-[pop_160ms_var(--ease-settle)]";
export const itemClass = cx(
  "flex min-h-10 sm:min-h-8 cursor-default items-center rounded-tab px-2.5 outline-none",
  "data-hovered:bg-nav data-focused:bg-nav data-selected:font-semibold data-focus-visible:outline-2 data-focus-visible:-outline-offset-2 data-focus-visible:outline-focus",
);
