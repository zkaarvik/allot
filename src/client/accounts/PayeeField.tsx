/** The payee field: type any name, or choose one used before, which fills in its last category (product plan §5.3). */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useRef, useState } from "react";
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
}

export function PayeeField({ planId, ...props }: PayeeFieldProps) {
  const payees = useQuery(payeesQuery(planId)).data?.payees;
  return <PayeeInput payees={payees ?? []} {...props} />;
}

/** The field itself, given its payees. Nothing is chosen unless it's clicked or reached with the arrow keys: a new name stays as typed. */
export function PayeeInput({
  payees,
  value,
  onChange,
  onKnown,
  compact = false,
  autoFocus,
}: Omit<PayeeFieldProps, "planId"> & { payees: readonly PayeeOption[] }) {
  // React Aria opens the list whenever the text changes, filling in a chosen name included. With nothing
  // more to offer for that name, the list stays closed.
  const [picked, setPicked] = useState<string | null>(null);
  const options = value === picked ? [] : matchPayees(payees, value);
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
      className="flex min-w-0 flex-col gap-1"
    >
      <Label className={compact ? "sr-only" : labelClass}>Payee</Label>
      <TypedInput
        autoFocus={autoFocus}
        placeholder={compact ? "Payee" : undefined}
        className={compact ? compactInputClass : inputClass}
        onLeave={() => {
          const known = payeeNamed(payees, value);
          if (known) onKnown?.(known);
        }}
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
 */
function TypedInput({
  autoFocus,
  placeholder,
  className,
  onLeave,
}: {
  autoFocus?: boolean | undefined;
  placeholder?: string | undefined;
  className: string;
  onLeave: () => void;
}) {
  const state = useContext(ComboBoxStateContext);
  const arrowed = useRef(false);
  return (
    <Input
      autoComplete="off"
      autoFocus={autoFocus}
      placeholder={placeholder}
      className={className}
      onBlur={(e) => {
        // React Aria sends made-up blur events as the highlight moves through the list.
        if (e.nativeEvent.isTrusted) onLeave();
      }}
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
