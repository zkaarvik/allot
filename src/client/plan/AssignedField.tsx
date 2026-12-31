import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { notAnAmount, parseAmount } from "../../domain/amountInput";
import { closerToZero } from "../../domain/assignLimit";
import { type Cents, amountText, cents, formatMoney } from "../../domain/money";
import { useReadOnly } from "../lib/connection";
import { useCurrency } from "../lib/planSettings";

import { useWide } from "../accounts/rows";
import { showToast } from "../lib/toast";
import { useCounted } from "../ui/counting";
import { cx } from "../ui/cx";
import { useDimmed } from "../ui/Dims";
import { AssignKeys, type WaitingMoney } from "./AssignKeys";

interface AssignedFieldProps {
  categoryId: string;
  categoryName: string;
  assigned: Cents;
  onAssign: (amount: Cents) => void;
  /** Shown beside a phone's keys while typing. */
  waiting: WaitingMoney;
  /** Why more can't be assigned, in a month too far ahead: what's there can then only be lowered or removed. */
  limit?: string | null;
  className?: string;
}

/** Every Assigned field on the screen, in order, for moving up and down with the keyboard. */
function fields(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>("input[data-assigned]")];
}

const beside = (field: HTMLInputElement, step: 1 | -1) => {
  const all = fields();
  return all[all.indexOf(field) + step];
};

/** Moves to the Assigned field of the category above or below this one, or to its own when it's the first or last. */
export function focusAssignedBeside(categoryId: string, step: 1 | -1) {
  const own = fields().find((field) => field.dataset["assigned"] === categoryId);
  if (own) (beside(own, step) ?? own).focus();
}

/**
 * On a phone the box looks as tall as the slot beside it, but the field is as tall as the row: its top and bottom borders
 * are clear, and the outline is drawn inside them. Room around a shorter field wouldn't do, even in a label: a phone
 * gives a tap between two fields to either one. The focus darkens that outline, since one around the field would be taller.
 */
const phoneBox =
  "max-sm:h-11 max-sm:rounded-[10px/17px] max-sm:border-y-7 max-sm:border-transparent max-sm:bg-clip-padding max-sm:px-[7px] max-sm:inset-ring max-sm:inset-ring-edge/60 max-sm:hover:inset-ring-edge-strong max-sm:focus:inset-ring-edge-strong";

/** A key that goes on with a sum, typed by itself. */
const SIGN = /^[+\-−–*×/÷]$/;

/**
 * A category's assigned amount, typed in place (product plan §3.1: the plan grid is keyboard-first). The one amount
 * in a row that's typed, so it always looks like a field.
 * It accepts math: "+50" adds $50.00 to what's there, and shows as "300.00+50" when that's $300.00. Enter and the
 * arrow keys save and move to the next category, and the arrows stay in the first and last; Escape puts the amount
 * back. An empty field is $0.00. A phone's number pad has none of those keys, so they're above it (AssignKeys).
 */
export function AssignedField({
  categoryId,
  categoryName,
  assigned,
  onAssign,
  waiting,
  limit = null,
  className,
}: AssignedFieldProps) {
  const currency = useCurrency();
  const offline = useReadOnly();
  const readOnly = offline || (limit !== null && assigned === 0);
  const wide = useWide();
  const dimmed = useDimmed();
  const [editing, setEditing] = useState(false);
  /** What was typed, or null while the field has the focus but not a change: it then follows the amount, also when that's undone. */
  const [draft, setDraft] = useState<string | null>(null);
  /** The amount's text when typing began, or "" for none. A draft that still starts with it is a whole sum by itself. */
  const [before, setBefore] = useState("");
  /** The amount typed last. The field shows it at once; an amount changed from elsewhere, as by moving money, counts to its new value. */
  const [typed, setTyped] = useState<Cents | null>(null);
  const shown = useCounted(assigned, editing || typed === assigned);
  /** Set when a key already saved or cancelled, so the blur that follows does nothing. */
  const handled = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  /** Set by a click that focused the field, so its mouse-up doesn't clear the selection. */
  const clickedIn = useRef(false);

  // Until something is typed, the whole amount is selected once the editable text is in place, before the next paint,
  // so the first key typed replaces the amount (or goes after it, for "+") rather than landing wherever the click
  // put the cursor.
  const untouched = editing && draft === null;
  useLayoutEffect(() => {
    if (untouched) input.current?.select();
  }, [untouched, assigned]);

  function stop() {
    setEditing(false);
    setDraft(null);
  }

  /** The amount's text as typing begins, kept for the rest of it. */
  function begin() {
    if (draft !== null) return before;
    const start = assigned === 0 ? "" : amountText(assigned, currency);
    setBefore(start);
    return start;
  }

  function type(text: string) {
    begin();
    setDraft(text);
  }

  /**
   * A sign goes after everything in the field, wherever the cursor is and whatever is selected: it adds to or takes off
   * the full amount. The browser then puts the cursor at the end, because the text isn't what it typed.
   */
  function typeSign(sign: string) {
    const start = begin();
    setDraft((draft || start) + sign);
  }

  /** What the text comes to: $0.00 when it's empty. "-50.00+10" is the sum it looks like, not that much off an amount of -50.00. */
  function read(text: string) {
    if (text.trim() === "") return cents(0);
    return parseAmount(text, startOf(text), currency);
  }

  /** The amount a leading sign works on: none when the text begins with the whole amount. */
  function startOf(text: string) {
    return before !== "" && text.startsWith(before) ? cents(0) : assigned;
  }

  /** Saves the typed amount. Returns false when the text isn't an amount, leaving it to be fixed. */
  function commit(input: HTMLInputElement, { keepInvalid }: { keepInvalid: boolean }): boolean {
    if (draft === null) {
      stop();
      return true;
    }
    const amount = read(draft);
    if (amount === null) {
      if (!keepInvalid) stop();
      showToast({
        tone: "error",
        message: `${notAnAmount(draft, startOf(draft), currency)} Type one such as 250, or +50 to add to ${categoryName}.`,
      });
      if (keepInvalid) input.select();
      return false;
    }
    if (limit !== null && amount !== assigned && !closerToZero(assigned, amount)) {
      if (!keepInvalid) stop();
      showToast({ tone: "error", message: limit });
      if (keepInvalid) input.select();
      return false;
    }
    stop();
    if (amount !== assigned) {
      setTyped(amount);
      onAssign(amount);
    }
    return true;
  }

  /** What's typed so far comes to, or null while it isn't an amount. */
  const total = draft === null ? null : read(draft);
  const allowed = total !== null && (limit === null || closerToZero(assigned, total));
  const left = allowed && total !== assigned ? cents(waiting.amount - (total - assigned)) : null;

  const sum = draft !== null && /[+\-−–*×/÷]/.test(draft.trim().slice(1));

  /** Saves the amount and goes to the category after this one, or finishes at the last. */
  function goToNext() {
    const field = input.current;
    if (!field || !commit(field, { keepInvalid: true })) return;
    const next = beside(field, 1);
    handled.current = true;
    if (next) next.focus();
    else field.blur();
  }

  function finish() {
    const field = input.current;
    if (!field || !commit(field, { keepInvalid: true })) return;
    handled.current = true;
    field.blur();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const field = event.currentTarget;
    if (event.key === "Escape") {
      handled.current = true;
      stop();
      field.blur();
    } else if (event.key === "Enter" || event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!commit(field, { keepInvalid: true })) return;
      const next = beside(field, event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey) ? -1 : 1);
      if (!next && event.key !== "Enter") {
        // Still here, so ready for another amount.
        setEditing(!readOnly);
        return;
      }
      handled.current = true;
      if (next) next.focus();
      else field.blur();
    }
  }

  return (
    <>
      <input
        ref={input}
        data-assigned={categoryId}
        // Not while typing: if the connection drops then, saving the amount says why it can't be saved.
        readOnly={readOnly && !editing}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        aria-label={`Assigned to ${categoryName}`}
        value={
          !editing ? formatMoney(shown, currency) : (draft ?? (assigned === 0 ? "" : amountText(assigned, currency)))
        }
        onMouseDown={(e) => {
          clickedIn.current = document.activeElement !== e.currentTarget;
        }}
        onMouseUp={(e) => {
          if (clickedIn.current) e.preventDefault();
          clickedIn.current = false;
        }}
        onFocus={() => {
          if (readOnly) return;
          setEditing(true);
        }}
        onChange={(e) => {
          const key = (e.nativeEvent as InputEvent).data;
          if (key && SIGN.test(key)) typeSign(key);
          else type(e.target.value);
        }}
        onBlur={(e) => {
          if (handled.current) {
            handled.current = false;
            return;
          }
          commit(e.currentTarget, { keepInvalid: false });
        }}
        onKeyDown={onKeyDown}
        className={cx(
          "tabular min-w-0 bg-raised text-right outline-none transition-[color,background-color,border-color,opacity]",
          phoneBox,
          "sm:h-[22px] sm:rounded-tab sm:border sm:border-edge/60 sm:px-[7px] sm:hover:border-edge-strong sm:focus:border-edge-strong sm:focus-visible:outline-2 sm:focus-visible:-outline-offset-1 sm:focus-visible:outline-focus",
          // Room for both parts of a sum, over the end of the category's name (`fixedName` in PlanScreen is at z-2).
          sum ? "relative -ml-16 sm:z-3 w-[calc(100%+4rem)]" : "w-full",
          !editing && assigned === 0 ? "text-slate" : "text-ink",
          // Nothing can be typed here, so it doesn't look like a field.
          limit !== null && assigned === 0 && "bg-transparent! max-sm:inset-ring-transparent! sm:border-transparent!",
          // What's being typed is new.
          !editing && dimmed,
          className,
        )}
      />
      {editing && !wide && (
        <AssignKeys
          field={input}
          waiting={waiting}
          left={left}
          // Only for a sum: an amount typed by itself says what it comes to.
          result={draft !== null && /[+\-−*/]/.test(draft) ? total : null}
          onSign={typeSign}
          onNext={goToNext}
          onSave={finish}
        />
      )}
    </>
  );
}
