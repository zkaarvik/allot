/** Form fields for the transaction dialog, on React Aria for keyboard and screen reader behaviour. */
import { type ContextType, type ReactElement, type RefObject, useContext, useEffect, useRef, useState } from "react";
import { amountText, cents } from "../../domain/money";
import { useCurrency } from "../lib/planSettings";
import {
  Button as AriaButton,
  ComboBox,
  ComboBoxStateContext,
  Input,
  Label,
  TextField,
  ListBox,
  ListBoxItem,
  Select,
  SelectValue,
} from "react-aria-components";
import { type AccountSummary, useAvailable } from "../lib/plan";
import type { CategoryGroup } from "../lib/register";
import { cx } from "../ui/cx";
import { CategoryField } from "./CategorySheet";
import { useWide } from "./rows";
import { Money } from "../ui/Money";
import { Popover } from "../ui/Popover";

export const labelClass = "text-small font-semibold text-slate";
const inputBase =
  "w-full min-w-0 bg-raised text-ink outline-none placeholder:text-slate focus:border-ink data-invalid:border-brick disabled:opacity-60";
export const inputClass = `${inputBase} border-2 border-transparent h-11 rounded-control px-3 sm:h-9`;
/** Fields inside a register row: shorter, with less padding, and outlined, since a row has nothing else to show where each one is. */
export const compactInputClass = `${inputBase} border border-edge-strong focus:inset-ring focus:inset-ring-ink h-8 rounded-tab px-2 text-[0.875rem] sm:text-body`;
/** A choice in a row of filters: as wide as what it says, which names it, so its label is only for screen readers. */
export const slimInputClass = "h-8 max-w-[220px] rounded-tab border-2 bg-raised px-2 text-small text-ink outline-none data-focus-visible:border-ink focus:border-ink";
export const popoverClass =
  "w-(--trigger-width) min-w-[220px] rounded-control bg-chalk p-1 text-ink shadow-pop outline-none data-entering:animate-[pop_160ms_var(--ease-settle)]";
export const itemClass = cx(
  "flex min-h-10 sm:min-h-8 cursor-default items-center rounded-tab px-2.5 outline-none",
  "data-hovered:bg-nav data-focused:bg-nav data-selected:font-semibold data-focus-visible:outline-2 data-focus-visible:outline-focus",
);

function Chevron() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 flex-none">
      <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

interface CategoryPickerProps {
  groups: CategoryGroup[];
  value: string | null;
  onChange: (categoryId: string | null) => void;
  label: string;
  /** Hide the label visually, for the lines of a split where a column heading names the field. */
  hideLabel?: boolean;
  /** The smaller size, for a register row. */
  compact?: boolean;
  autoFocus?: boolean;
  className?: string;
}

/** What a category has available this month, at the end of its row in a list to choose from. */
export function Left({ amount }: { amount: number }) {
  return (
    <span className="flex-none text-small font-normal">
      <Money amount={cents(amount)} tone="balance" className={cx(amount >= 0 && "text-slate")} />
      <span className="sr-only"> available</span>
    </span>
  );
}

/** Chooses a category, each with what it has this month: typed to filter, or on a phone from a sheet of them. Hidden categories are left out unless one is already chosen. */
export function CategoryPicker(props: CategoryPickerProps) {
  const wide = useWide();
  const available = useAvailable();
  if (wide) return <TypedPicker {...props} available={available} />;
  const { label, hideLabel, groups, value, onChange, className } = props;
  return <CategoryField label={label} hideLabel={hideLabel} groups={groups} value={value} onChange={onChange} className={className} />;
}

/** The picker on a wider screen. Exported for its tests. */
export function TypedPicker({ groups, available, value, onChange, label, hideLabel, compact, autoFocus, className }: CategoryPickerProps & { available: ReadonlyMap<string, number> }) {
  // A flat list, each category with its group beside it. (React Aria's list sections crash React's
  // development render logging, so groups aren't separate sections.)
  const options = groups.flatMap((g) =>
    g.categories
      .filter((c) => (!c.hidden && !g.hidden) || c.id === value)
      .map((c) => ({ id: c.id, name: c.name, group: g.name, left: available.get(c.id) })),
  );

  const selectedName = options.find((o) => o.id === value)?.name ?? "";
  // The item highlighted with the arrow keys. React Aria also highlights the item under the pointer,
  // but pointing at an item is only a preview for a click, so leaving the field doesn't choose it.
  const keyboardKeyRef = useRef<string | null>(null);

  return (
    <ComboBox
      defaultItems={options}
      selectedKey={value}
      // React Aria builds the list after the first render, so it can't fill in the chosen name itself.
      defaultInputValue={selectedName}
      onSelectionChange={(key) => onChange(key === null ? null : String(key))}
      menuTrigger="focus"
      className={cx("flex min-w-0 flex-col gap-1", className)}
    >
      <Label className={hideLabel ? "sr-only" : labelClass}>{label}</Label>
      <div className="relative">
        <PickerInput
          keyboardKeyRef={keyboardKeyRef}
          selectedName={selectedName}
          onPick={onChange}
          autoFocus={autoFocus}
          className={cx(compact ? compactInputClass : inputClass, compact ? "pr-8" : "pr-10")}
        />
        <AriaButton className={cx("absolute inset-y-0 right-0 grid place-items-center text-slate outline-none", compact ? "w-8" : "w-10")}>
          <Chevron />
        </AriaButton>
      </div>
      {/* Wider than the field in a register row, where a name, its group and an amount wouldn't fit. */}
      <Popover offset={4} className={cx(popoverClass, "min-w-[320px]!")}>
        <PickerList keyboardKeyRef={keyboardKeyRef}>
          {(option: (typeof options)[number]) => (
            <ListBoxItem id={option.id} textValue={option.name} className={cx(itemClass, "justify-between gap-3")}>
              <div className="flex min-w-0 items-baseline gap-2">
                <span className="truncate">{option.name}</span>
                {/* Gives way before the category's own name does. */}
                <span className="min-w-0 shrink-[999] truncate text-small font-normal text-slate">{option.group}</span>
              </div>
              {option.left !== undefined && <Left amount={option.left} />}
            </ListBoxItem>
          )}
        </PickerList>
      </Popover>
    </ComboBox>
  );
}

type ComboBoxState = NonNullable<ContextType<typeof ComboBoxStateContext>>;

/**
 * The item that leaving the field would choose: the one highlighted with the arrow keys, or else the
 * first match for text typed as a new search. Null when leaving would keep the current choice.
 */
function itemToPick(state: ComboBoxState | null, selectedName: string, keyboardKey: string | null): string | null {
  if (!state) return null;
  if (keyboardKey != null && state.collection.getItem(keyboardKey)) return keyboardKey;
  const typed = state.inputValue.trim();
  if (typed === "" || typed === selectedName) return null;
  const first = [...state.collection].find((node) => node.type === "item");
  return first ? String(first.key) : null;
}

/**
 * The picker's list. Pointing at an item highlights it, as a preview for a click; it doesn't change
 * what Tab, Enter or a click away would choose.
 */
function PickerList<T extends object>({ keyboardKeyRef, children }: { keyboardKeyRef: RefObject<string | null>; children: (item: T) => ReactElement }) {
  const state = useContext(ComboBoxStateContext);
  // While the pointer is in the list, the item under it is the only highlight; moving the pointer out
  // or pressing a key shows what Tab would choose again.
  const [pointing, setPointing] = useState(false);
  useEffect(() => {
    if (!pointing) return;
    const stop = () => setPointing(false);
    window.addEventListener("keydown", stop, true);
    return () => window.removeEventListener("keydown", stop, true);
  }, [pointing]);
  return (
    <div
      className="flex min-h-0 flex-col"
      onPointerMove={() => setPointing(true)}
      onPointerLeave={() => {
        // The highlight goes back to what Tab would choose.
        setPointing(false);
        state?.selectionManager.setFocusedKey(keyboardKeyRef.current);
      }}
    >
      <ListBox<T>
        className={cx(
          "max-h-[300px] overflow-y-auto outline-none",
          pointing ? "[&_[data-focused]:not([data-hovered])]:bg-transparent" : "[&_[data-hovered]:not([data-focused])]:bg-transparent",
        )}
        renderEmptyState={() => <p className="px-2.5 py-2 text-small text-slate">No category has that name.</p>}
      >
        {children}
      </ListBox>
    </div>
  );
}

/**
 * The picker's text field. Typing filters the list; leaving the field (Tab, a click elsewhere) or
 * pressing Enter with nothing highlighted chooses the first match, so typing "gro" and moving on
 * chooses Groceries without reaching for the list.
 */
function PickerInput({
  selectedName,
  onPick,
  keyboardKeyRef,
  autoFocus,
  className,
}: {
  selectedName: string;
  onPick: (id: string) => void;
  keyboardKeyRef: RefObject<string | null>;
  autoFocus?: boolean;
  className: string;
}) {
  const state = useContext(ComboBoxStateContext);

  // An arrow key moves the highlight; the item it lands on is the keyboard's. Typing starts a new
  // search, which clears it.
  const navigating = useRef(false);
  const skipBlur = useRef(false);
  const focusedKey = state?.selectionManager.focusedKey;
  const inputValue = state?.inputValue;
  useEffect(() => {
    if (!navigating.current) return;
    navigating.current = false;
    keyboardKeyRef.current = focusedKey == null ? null : String(focusedKey);
  }, [focusedKey, keyboardKeyRef]);
  useEffect(() => {
    keyboardKeyRef.current = null;
  }, [inputValue, keyboardKeyRef]);

  // React Aria's highlight is what screen readers announce (aria-activedescendant), so it's kept on the
  // item Tab would choose. React Aria clears it whenever the text changes; this puts it back on the
  // next render.
  useEffect(() => {
    if (!state?.isOpen || state.selectionManager.focusedKey != null) return;
    const key = itemToPick(state, selectedName, keyboardKeyRef.current);
    if (key == null) return;
    const manager = state.selectionManager;
    manager.setFocusedKey(key);
    // When the first letter typed also opens the list, the list sets its own starting highlight in
    // the same update, after this; setting it again once the update is done makes this one stick.
    queueMicrotask(() => manager.setFocusedKey(key));
  });

  // A field focused as it appears gets its focus before React Aria has built the list, which then stays
  // closed, so this opens it once there is one.
  const input = useRef<HTMLInputElement>(null);
  const opensItself = useRef(autoFocus ?? false);
  // Whether the person has done nothing in it since, when Escape still goes back in one key.
  const untouched = useRef(autoFocus ?? false);
  useEffect(() => {
    if (!opensItself.current || !state) return;
    if (state.isOpen || document.activeElement !== input.current) opensItself.current = false;
    else state.open(null, "focus");
  });

  /** Chooses the item leaving the field would choose (see itemToPick). Returns whether it did. */
  function pickFirst(): boolean {
    const key = itemToPick(state, selectedName, keyboardKeyRef.current);
    keyboardKeyRef.current = null;
    const item = key == null ? null : state?.collection.getItem(key);
    if (!state || key == null || !item) return false;
    onPick(key);
    state.setInputValue(item.textValue);
    state.close();
    return true;
  }

  return (
    <Input
      ref={input}
      placeholder="Choose a category"
      // Found by the payee field, which fills in a category (useLastCategory).
      data-picker="category"
      autoFocus={autoFocus}
      // React Aria sends made-up focus and blur events to the field as the highlight moves through the
      // list ("virtual focus"); real focus never leaves the field. Only real ones count here, or typing
      // would be selected over and the first match chosen too soon.
      onFocus={(e) => {
        if (e.nativeEvent.isTrusted) e.currentTarget.select();
      }}
      // Focus opens the list, but a click on the field that already has it wouldn't.
      onClick={() => {
        untouched.current = false;
        if (state && !state.isOpen) state.open(null, "focus");
      }}
      onBlur={(e) => {
        if (!e.nativeEvent.isTrusted) return;
        untouched.current = false;
        if (skipBlur.current) skipBlur.current = false;
        else pickFirst();
      }}
      // Runs before React Aria's own keys. React Aria would choose whatever is highlighted, including
      // the item under the pointer, and on Tab puts the old name back before the field loses focus; so
      // unless the keyboard put the highlight there, Tab and Enter are handled here.
      onKeyDownCapture={(e) => {
        if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End"].includes(e.key)) navigating.current = true;
        // Closes only the list the person opened or used. React Aria would pass the key on, and it cancels the row
        // or dialog around the field.
        const leaving = untouched.current;
        untouched.current = false;
        if (e.key === "Escape" && state?.isOpen && !leaving) {
          e.preventDefault();
          e.stopPropagation();
          keyboardKeyRef.current = null;
          state.revert();
          return;
        }
        if ((e.key !== "Tab" && e.key !== "Enter") || !state) return;
        const highlightedKey = state.selectionManager.focusedKey;
        if (state.isOpen && highlightedKey != null && String(highlightedKey) === keyboardKeyRef.current) return;
        if (e.key === "Enter" && !state.isOpen) return;
        e.stopPropagation();
        const picked = pickFirst();
        if (e.key === "Tab") skipBlur.current = picked;
        else {
          e.preventDefault();
          if (!picked) state.close();
        }
      }}
      className={className}
    />
  );
}

interface AccountSelectProps {
  accounts: AccountSummary[];
  value: string;
  onChange: (accountId: string) => void;
  label: string;
  isDisabled?: boolean;
  /** The smaller size, for a register row, where the column names the field. */
  compact?: boolean;
  className?: string;
}

/** Chooses one of the plan's accounts: budget accounts first, then tracking accounts. */
export function AccountSelect({ accounts, value, onChange, label, isDisabled, compact = false, className }: AccountSelectProps) {
  return (
    <Select
      selectedKey={value || null}
      onSelectionChange={(key) => onChange(String(key))}
      isDisabled={isDisabled}
      placeholder="Choose an account"
      className={cx("flex min-w-0 flex-col gap-1", className)}
    >
      <Label className={compact ? "sr-only" : labelClass}>{label}</Label>
      <AriaButton className={cx(compact ? compactInputClass : inputClass, "flex items-center justify-between gap-2 text-left data-disabled:opacity-60 data-focus-visible:border-ink")}>
        <SelectValue className="truncate data-placeholder:text-slate" />
        <Chevron />
      </AriaButton>
      <Popover offset={4} className={popoverClass}>
        <ListBox items={accounts} className="max-h-[300px] overflow-y-auto outline-none">
          {(account) => (
            <ListBoxItem id={account.id} textValue={account.name} className={cx(itemClass, "justify-between gap-3")}>
              {account.name}
              {!account.onBudget && <span className="text-small text-slate">Tracking</span>}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}

export function DateField({ value, onChange, label = "Date" }: { value: string; onChange: (date: string) => void; label?: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className={labelClass}>{label}</span>
      <input type="date" required value={value} onChange={(e) => onChange(e.target.value)} className={cx(inputClass, "tabular min-w-0")} />
    </label>
  );
}

export function AmountField({ label, value, onChange, hideLabel, autoFocus, large = false }: { label: string; value: string; onChange: (text: string) => void; hideLabel?: boolean; autoFocus?: boolean; /** What a form starts with, such as a purchase at the till. */ large?: boolean }) {
  const currency = useCurrency();
  return (
    <TextField value={value} onChange={onChange} className="flex min-w-0 flex-col gap-1">
      <Label className={hideLabel ? "sr-only" : labelClass}>{label}</Label>
      <Input
        inputMode="decimal"
        autoComplete="off"
        autoFocus={autoFocus}
        // "0.00" in dollars, "0" in yen.
        placeholder={amountText(cents(0), currency)}
        onFocus={(e) => e.currentTarget.select()}
        className={cx(inputClass, "tabular text-right", large ? "font-display text-[1.5rem] font-bold" : "font-semibold")}
      />
    </TextField>
  );
}

