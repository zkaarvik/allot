/**
 * A split's lines under its row, in the register and in what waits to be approved: shown, or as fields in a
 * row that's changed in place. They use the row's own columns, and a branch drawn down from the word "Split"
 * joins each one to the transaction it's part of.
 */
import { flushSync } from "react-dom";
import { Button as AriaButton, Input, type PressEvent, TextField } from "react-aria-components";
import { amountText, cents, formatMoney } from "../../domain/money";
import { fieldsStyle } from "../lib/columnWidths";
import { useCurrency } from "../lib/planSettings";
import type { CategoryGroup } from "../lib/register";
import { useNarrow } from "../lib/useBeside";
import { clipped } from "../ui/clipped";
import { cx } from "../ui/cx";
import { byKeyboard } from "../ui/focus";
import { Money } from "../ui/Money";
import { compactInputClass } from "../ui/fieldStyles";
import { Cross } from "../ui/icons";
import type { Field } from "./EditRow";
import { CategoryPicker } from "./fields";
import type { CategoryLabel, LineDraft, LineLabel, SplitCheck } from "./transactionForm";

/** The branch beside a line: down from the one above, and on to the next unless it's the last. `from` is how far above the line it starts, to close the gap there. */
export function Branch({ last, from }: { last: boolean; from: "top-0" | "-top-1" | "-top-1.5" }) {
  return (
    <span aria-hidden="true" className="relative w-3.5 flex-none self-stretch">
      <span
        className={cx(
          "absolute bottom-1/2 left-1 w-2.5 rounded-bl-[5px] border-b-[1.5px] border-l-[1.5px] border-edge-strong",
          from,
        )}
      />
      {!last && <span className="absolute top-0 bottom-0 left-1 border-l-[1.5px] border-edge-strong" />}
    </span>
  );
}

/** The cells before the category's, which the row above fills in for all its lines. */
function Before({ showAccount }: { showAccount: boolean }) {
  return (
    <>
      <span />
      {showAccount && <span className="hidden roomy:block" />}
      <span />
    </>
  );
}

export function LineCategory({ category }: { category: CategoryLabel }) {
  if (category.kind === "needs")
    return (
      <span {...clipped()} className="truncate rounded-tab bg-needs px-1.5 font-semibold text-needs-text">
        Needs a category
      </span>
    );
  return (
    <span {...clipped()} className="min-w-0 truncate">
      {category.kind === "name" ? category.text : "No category"}
    </span>
  );
}

interface SplitRowsProps {
  lines: LineLabel[];
  payee: string;
  grid: string;
  showAccount: boolean;
  /** Changes the row in place, with the cursor in the cell that was clicked. */
  onEdit: (focus: Field, lineId: string) => void;
}

/** The lines of a split on a wider screen, smaller and quieter than the transaction they add up to. */
export function SplitRows({ lines, payee, grid, showAccount, onEdit }: SplitRowsProps) {
  return (
    <ul aria-label={`Split of ${payee}`} className="pb-1 text-small text-slate">
      {lines.map((line, index) => {
        const cell = (focus: Field) => ({ onClick: () => onEdit(focus, line.id) });
        return (
          <li key={line.id} className={cx("grid min-h-[22px] items-center gap-x-2.5", grid)}>
            <Before showAccount={showAccount} />
            <span {...cell("category")} className="flex min-w-0 items-center gap-1.5 self-stretch">
              <Branch last={index === lines.length - 1} from="-top-1" />
              <LineCategory category={line.category} />
            </span>
            <span {...cell("memo")} {...clipped()} className="hidden self-stretch content-center truncate roomy:block">
              {line.memo}
            </span>
            <span {...cell("amount")} {...clipped()} className="self-stretch content-center truncate text-right">
              <Money amount={cents(line.amount)} tone="signed" />
            </span>
            <span />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Removes the line whose button was pressed. By keyboard, the focus goes to the button of the line that takes its
 * place, or to the amount when only one is left, which can't be removed. The lines are marked `data-line`, in a group.
 */
export function removeLine(event: PressEvent, index: number, remove: () => void) {
  const group = event.target.closest("[role=group], fieldset");
  if (!group || !byKeyboard(event)) return remove();
  flushSync(remove);
  const lines = [...group.querySelectorAll("[data-line]")];
  const line = lines[Math.min(index, lines.length - 1)];
  [...(line?.querySelectorAll<HTMLElement>("input, button:enabled") ?? [])].at(-1)?.focus();
}

interface SplitFieldsProps {
  lines: LineDraft[];
  groups: CategoryGroup[];
  grid: string;
  showAccount: boolean;
  /** The line and field the cursor starts in. */
  focus: { key: string; field: Field } | null;
  onChange: (lines: LineDraft[]) => void;
}

/** The lines of a split as fields, under the fields of the row they belong to. */
export function SplitFields({ lines, groups, grid, showAccount, focus, onChange }: SplitFieldsProps) {
  const currency = useCurrency();
  const narrow = useNarrow();
  const change = (key: string, part: Partial<LineDraft>) =>
    onChange(lines.map((l) => (l.key === key ? { ...l, ...part } : l)));
  return (
    <div role="group" aria-label="Split across categories" style={fieldsStyle}>
      {lines.map((line, index) => {
        const starts = (field: Field) => focus?.key === line.key && focus.field === field;
        return (
          <div key={line.key} data-line className={cx("grid items-center gap-x-2.5", grid)}>
            {!narrow && <Before showAccount={showAccount} />}
            <span
              className={cx(
                "flex min-w-0 items-center gap-1.5 self-stretch pt-1.5",
                narrow && "col-start-1 col-span-3",
              )}
            >
              <Branch last={index === lines.length - 1} from="-top-1.5" />
              <CategoryPicker
                label={`Category for line ${index + 1}`}
                hideLabel
                compact
                autoFocus={starts("category")}
                className="flex-1"
                groups={groups}
                value={line.categoryId}
                onChange={(categoryId) => change(line.key, { categoryId })}
              />
            </span>
            <TextField
              aria-label={`Memo for line ${index + 1}`}
              value={line.memo}
              onChange={(memo) => change(line.key, { memo })}
              autoFocus={starts("memo")}
              className="hidden pt-1.5 roomy:block"
            >
              <Input autoComplete="off" placeholder="Memo" className={compactInputClass} />
            </TextField>
            <TextField
              aria-label={`Amount for line ${index + 1}`}
              value={line.amount}
              onChange={(amount) => change(line.key, { amount })}
              autoFocus={starts("amount")}
              className="pt-1.5"
            >
              <Input
                inputMode="decimal"
                autoComplete="off"
                placeholder={amountText(cents(0), currency)}
                onFocus={(e) => e.currentTarget.select()}
                className={cx(compactInputClass, "tabular text-right")}
              />
            </TextField>
            <AriaButton
              aria-label={`Remove line ${index + 1}`}
              isDisabled={lines.length <= 1}
              onPress={(e) => removeLine(e, index, () => onChange(lines.filter((l) => l.key !== line.key)))}
              className="mt-1.5 grid size-8 place-items-center justify-self-end rounded-tab text-slate outline-none data-disabled:opacity-40 data-focus-visible:outline-2 data-focus-visible:outline-focus data-hovered:bg-raised"
            >
              <Cross className="size-4" />
            </AriaButton>
          </div>
        );
      })}
    </div>
  );
}

/** How a split's lines compare with its total, as they're typed. Empty until both can be read. */
export function SplitNote({ check, className }: { check: SplitCheck; className?: string }) {
  const currency = useCurrency();
  return (
    <p
      aria-live="polite"
      className={cx(
        "text-small",
        check.kind === "over" ? "font-semibold text-negative" : check.kind === "matches" ? "text-inflow" : "text-slate",
        className,
      )}
    >
      {check.kind === "matches"
        ? "The lines add up to the total."
        : check.kind === "left"
          ? `${formatMoney(check.amount, currency)} left to split.`
          : check.kind === "over"
            ? `${formatMoney(check.amount, currency)} over the total.`
            : null}
    </p>
  );
}
