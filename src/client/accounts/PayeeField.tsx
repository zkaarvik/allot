/** The payee field: type any name, or choose one used before, which fills in its last category (product plan §5.3). */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import { ComboBox, ComboBoxStateContext, Input, Label, ListBox, ListBoxItem } from "react-aria-components";
import { matchPayees, payeeCategoryQuery, payeeNamed, type PayeeOption, payeesQuery } from "../lib/payees";
import { cx } from "../ui/cx";
import { compactInputClass, inputClass, itemClass, labelClass, popoverClass } from "../ui/fieldStyles";
import { Popover } from "../ui/Popover";

interface PayeeFieldProps {
  planId: string;
  value: string;
  onChange: (payee: string) => void;
  /** A payee used before was chosen, or its whole name typed. */
  onKnown?: ((payee: PayeeOption) => void) | undefined;
  /** The smaller size, for a register row, where the column names the field. */
  compact?: boolean;
  autoFocus?: boolean;
  className?: string | undefined;
}

export function PayeeField({ planId, ...props }: PayeeFieldProps) {
  const payees = useQuery(payeesQuery(planId)).data?.payees;
  return <PayeeInput payees={payees} {...props} />;
}

const NONE: readonly PayeeOption[] = [];

/** The field itself, given its payees, or undefined until they're loaded. Nothing is chosen unless it's clicked or reached with the arrow keys: a new name stays as typed. */
export function PayeeInput({
  payees: loaded,
  value,
  onChange,
  onKnown,
  compact = false,
  autoFocus,
  className,
}: Omit<PayeeFieldProps, "planId"> & { payees: readonly PayeeOption[] | undefined }) {
  const payees = loaded ?? NONE;
  // React Aria opens the list whenever the text changes, filling in a chosen name included. With nothing
  // more to offer for that name, the list stays closed.
  const [picked, setPicked] = useState<string | null>(null);
  const options = value === picked ? [] : matchPayees(payees, value);
  const checkKnown = () => {
    const known = payeeNamed(payees, value);
    if (known) onKnown?.(known);
  };
  return (
    <ComboBox
      items={options}
      // The text is the value; a choice only fills it in.
      selectedKey={null}
      inputValue={value}
      onInputChange={onChange}
      onSelectionChange={(key) => {
        const chosen = payees.find((p) => p.id === key);
        if (!chosen) return;
        setPicked(chosen.name);
        onChange(chosen.name);
        onKnown?.(chosen);
      }}
      allowsCustomValue
      menuTrigger="input"
      className={cx("flex min-w-0 flex-col gap-1", className)}
    >
      <Label className={compact ? "sr-only" : labelClass}>Payee</Label>
      <TypedInput
        autoFocus={autoFocus}
        placeholder={compact ? "Payee" : undefined}
        className={compact ? compactInputClass : inputClass}
        loaded={loaded !== undefined}
        hasOptions={options.length > 0}
        onLeave={checkKnown}
      />
      <Popover offset={4} className={popoverClass}>
        <ListBox<PayeeOption> className="max-h-[300px] overflow-y-auto outline-none">
          {(payee) => (
            <ListBoxItem id={payee.id} textValue={payee.name} className={cx(itemClass, "truncate")}>
              {payee.name}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </ComboBox>
  );
}

/**
 * React Aria's Tab and Enter choose whatever is highlighted, including the item under a resting pointer.
 * Here they only do once an arrow key put the highlight there; otherwise Tab moves on and Enter saves
 * the form, with the name as typed.
 *
 * It also catches up when the payees load after someone starts typing, as on a slow connection: React Aria only opens
 * the list when the text changes, and a whole name typed before then wasn't known when the field was left.
 */
function TypedInput({
  autoFocus,
  placeholder,
  className,
  loaded,
  hasOptions,
  onLeave,
}: {
  autoFocus?: boolean | undefined;
  placeholder?: string | undefined;
  className: string;
  loaded: boolean;
  hasOptions: boolean;
  /** Called when the field is left, and again if the payees load after that. */
  onLeave: () => void;
}) {
  const state = useContext(ComboBoxStateContext);
  const arrowed = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  /** Whether anything was typed since the field was entered. */
  const typed = useRef(false);
  /** Whether the field has been left, with what it holds not looked up if the payees weren't there. */
  const left = useRef(false);
  const catchUp = useEffectEvent(() => {
    if (document.activeElement !== input.current) {
      if (left.current) onLeave();
    } else if (typed.current && hasOptions) state?.open(null, "input");
  });
  useEffect(() => {
    if (loaded) catchUp();
  }, [loaded]);
  return (
    <Input
      ref={input}
      autoComplete="off"
      // React Aria turns autocorrect off, and an iPhone's keyboard then starts in lower case unless told otherwise.
      autoCapitalize="sentences"
      autoFocus={autoFocus}
      placeholder={placeholder}
      className={className}
      onBlur={(e) => {
        // React Aria sends made-up blur events as the highlight moves through the list.
        if (!e.nativeEvent.isTrusted) return;
        typed.current = false;
        left.current = true;
        onLeave();
      }}
      onInput={() => (typed.current = true)}
      onKeyDownCapture={(e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") arrowed.current = true;
        else if (e.key !== "Tab" && e.key !== "Enter") arrowed.current = false;
        else if (!arrowed.current || state?.selectionManager.focusedKey == null) {
          e.stopPropagation();
          state?.close();
        }
      }}
    />
  );
}

interface CategoryHolder {
  payee: string;
  categoryId: string | null;
}

/**
 * Fills in the category a payee was last given. A category the person chose is never changed, only an
 * empty one or one that was filled in here for another payee.
 */
export function useLastCategory<T extends CategoryHolder>(planId: string, update: (change: (draft: T) => T) => void) {
  const queryClient = useQueryClient();
  const filled = useRef<string | null>(null);
  return async (payee: PayeeOption) => {
    const answer = await queryClient.fetchQuery(payeeCategoryQuery(planId, payee.id)).catch(() => null);
    if (!answer) return;
    // Someone already typing a category by the time the answer arrives keeps what they typed.
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.dataset.picker === "category" && active.value !== "") return;
    const before = filled.current;
    filled.current = answer.categoryId;
    update((draft) =>
      payeeNamed([payee], draft.payee) && (draft.categoryId === null || draft.categoryId === before)
        ? { ...draft, categoryId: answer.categoryId }
        : draft,
    );
    // Filled in while the field has the cursor: typing replaces it, as when tabbing to a filled field.
    requestAnimationFrame(() => {
      const field = document.activeElement;
      if (field instanceof HTMLInputElement && field.dataset.picker === "category") field.select();
    });
  };
}
