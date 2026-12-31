import { useBlocker } from "@tanstack/react-router";
import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { errorMessage } from "../lib/errorMessage";
import { useCurrency } from "../lib/planSettings";
import { Input, TextField } from "react-aria-components";
import { fieldsStyle } from "../lib/columnWidths";
import type { AccountSummary } from "../lib/plan";
import type { CategoryGroup, RegisterTransaction } from "../lib/register";
import { useToday } from "../lib/thisMonth";
import { useNarrow } from "../lib/useBeside";
import { Button } from "../ui/Button";
import { clipped } from "../ui/clipped";
import { cx } from "../ui/cx";
import { ClearedToggle } from "../ui/ClearedToggle";
import { compactInputClass } from "../ui/fieldStyles";
import { AccountSelect, CategoryPicker } from "./fields";
import { PayeeField, useLastCategory } from "./PayeeField";
import { useProblem } from "./useProblem";
import { type Added, useSaveDraft } from "./useSaveDraft";
import { SplitFields, SplitNote } from "./SplitRows";
import {
  blankLine,
  buildDraft,
  checkSplit,
  draftFrom,
  draftProblem,
  filledLines,
  isScheduled,
  lineAmountFrom,
  type RowLabels,
  newDraft,
  signedAmountText,
  signedLineText,
  startSplit,
  stopSplit,
  type TransactionDraft,
  withSignedAmount,
} from "./transactionForm";

/** The cells of a row that can be changed in place. */
export type Field = "date" | "payee" | "category" | "memo" | "amount";

interface EditRowProps {
  planId: string;
  t: RegisterTransaction;
  labels: RowLabels;
  grid: string;
  showAccount: boolean;
  accounts: AccountSummary[];
  groups: CategoryGroup[];
  /** The cell that was clicked, to put the cursor there. */
  focus: Field;
  /** The line of a split that was clicked, when it was one of its cells. */
  focusLine?: string | undefined;
  /** The cleared toggle, which saves on its own. */
  cleared: ReactNode;
  onDone: () => void;
  /** Says whether the row has changes that aren't saved yet. */
  onDirty: (dirty: boolean) => void;
  /** Goes up each time something tried to leave the row while it had changes; the row then draws attention to itself. */
  nudge: number;
  /** Asks the register to nudge this row: navigation away was held back. */
  onHeld: () => void;
  /**
   * Opens the dialog with the changes so far, for moving to another account, sharing or deleting. `changed` says
   * whether there are any.
   */
  onMore: (draft: TransactionDraft, changed: boolean) => void;
  /** Filled in when the row opens without counting as a change, such as a suggested category. */
  start?: Partial<TransactionDraft>;
  /**
   * For a transaction to approve: Enter saves any changes, then approves it. Called with the category
   * it has; `saved` says the changes (the category among them) were saved first, so the approval only
   * approves it, and otherwise approving gives it the category, such as a suggested one.
   */
  onApprove?: (categoryId: string | null, saved: boolean) => void;
}

/** The id of the row that adds a transaction, for the row being changed (`useRowEditing`). */
export const NEW_ROW = "new";

type AddRowProps = Pick<
  EditRowProps,
  "planId" | "grid" | "showAccount" | "accounts" | "groups" | "onDone" | "onDirty" | "nudge" | "onHeld" | "onMore"
> & {
  draft: TransactionDraft;
  /** It was added; the next one starts from its date and account. */
  onAdded: (draft: TransactionDraft, added: Added | null) => void;
};

/** An empty row for adding a transaction (desktop), first in the register under the names of its columns. Enter adds it and leaves a fresh row for the next. */
export function AddRow({ draft, onAdded, ...props }: AddRowProps) {
  return (
    <RowForm
      {...props}
      t={null}
      start={draft}
      labels={{ payee: "The new transaction", category: { kind: "none" } }}
      focus="payee"
      cleared={null}
      onAdded={onAdded}
    />
  );
}

/**
 * A register row changed in place (desktop): the row's cells become fields, with the cursor in the
 * one that was clicked. Enter saves; Escape puts the row back.
 */
export function EditRow(props: EditRowProps) {
  return <RowForm {...props} />;
}

/** What a split's lines hold, to tell whether they changed. Lines with nothing on them don't count. */
const linesHeld = (draft: TransactionDraft) =>
  JSON.stringify(draft.split ? filledLines(draft).map((l) => [l.lineId, l.categoryId, l.amount, l.memo]) : null);

/** Whether two drafts are split alike. Starting a split with nothing typed yet isn't a change. */
const splitAlike = (a: TransactionDraft, b: TransactionDraft) =>
  linesHeld(a) === linesHeld(b) || (a.split !== b.split && filledLines(a.split ? a : b).length === 0);

type RowFormProps = Omit<EditRowProps, "t"> & {
  t: RegisterTransaction | null;
  onAdded?: AddRowProps["onAdded"];
};

function RowForm({
  planId,
  t,
  labels,
  grid,
  showAccount,
  accounts,
  groups,
  focus,
  focusLine,
  cleared,
  onDone,
  onDirty,
  nudge,
  onHeld,
  onMore,
  start,
  onApprove,
  onAdded,
}: RowFormProps) {
  const currency = useCurrency();
  // In the row, a split line's amount is as it's typed there; `current` turns it into the draft's own.
  const [initial] = useState<TransactionDraft>(() => {
    const opened = { ...(t ? draftFrom(t, currency) : newDraft("", "")), ...start };
    return {
      ...opened,
      lines: opened.lines.map((l) => ({ ...l, amount: signedLineText(opened.direction, l.amount) })),
    };
  });
  const [draft, setDraft] = useState(initial);
  const [amountText, setAmountText] = useState(() => signedAmountText(initial));
  /** Where the cursor goes in a split: the line's cell that was clicked, or the line just added. */
  const [lineFocus, setLineFocus] = useState<{ key: string; field: Field } | null>(() => {
    const line =
      initial.lines.find((l) => l.lineId !== undefined && l.lineId === focusLine) ??
      (focus === "category" ? initial.lines[0] : undefined);
    return initial.split && line ? { key: line.key, field: focus } : null;
  });
  const today = useToday();
  const narrow = useNarrow();
  const saving = useSaveDraft(planId, today);
  const fillCategory = useLastCategory<TransactionDraft>(planId, setDraft);
  const helpId = useId();
  const form = useRef<HTMLFormElement>(null);

  const dirty =
    draft.date !== initial.date ||
    draft.payee !== initial.payee ||
    draft.categoryId !== initial.categoryId ||
    draft.memo !== initial.memo ||
    !splitAlike(draft, initial) ||
    amountText !== signedAmountText(initial);
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
    onDirty(dirty);
  }, [dirty, onDirty]);

  // Changes that aren't saved hold back navigation to another screen, and closing the tab asks first.
  useBlocker({
    shouldBlockFn: () => {
      if (!dirtyRef.current) return false;
      onHeld();
      return true;
    },
    enableBeforeUnload: () => dirtyRef.current,
  });

  // Each nudge shakes the row, says what to do, and puts the cursor back in it. Nudges from before
  // this row was opened don't count.
  const [nudgesBefore] = useState(nudge);
  const held = nudge > nudgesBefore;
  useEffect(() => {
    if (nudge <= nudgesBefore || !form.current) return;
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const shake = ["0px", "-5px", "5px", "-5px", "5px", "0px"].map((x) => ({ transform: `translateX(${x})` }));
      form.current.animate(shake, { duration: 320, easing: "ease-out" });
    }
    form.current.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
  }, [nudge, nudgesBefore]);

  const set = (change: Partial<TransactionDraft>) => setDraft((d) => ({ ...d, ...change }));

  const account = accounts.find((a) => a.id === (t ? t.accountId : draft.accountId));
  const transfer = draft.kind === "transfer";
  const from = accounts.find((a) => a.id === draft.accountId);
  const to = accounts.find((a) => a.id === draft.toAccountId);
  // A transfer has a category only when it moves money between a budget and a tracking account.
  const pickCategory = transfer
    ? from !== undefined && to !== undefined && from.onBudget !== to.onBudget
    : !draft.split && (account?.onBudget ?? true);
  /** The draft with the inline amount applied; a transfer's amount has no direction to change. */
  const current = (): TransactionDraft => {
    const signed = transfer
      ? { ...draft, amount: amountText.replace(/^[+\-−–]/, "").trim() }
      : withSignedAmount(draft, amountText);
    return draft.split
      ? { ...signed, lines: draft.lines.map((l) => ({ ...l, amount: lineAmountFrom(signed.direction, l.amount) })) }
      : signed;
  };

  function split() {
    const next = startSplit(draft);
    setDraft(next);
    // On to what's missing: the total, or else the first line's category or its amount.
    const [first] = next.lines;
    if (amountText.trim() === "") form.current?.querySelector<HTMLInputElement>("[data-amount]")?.focus();
    else if (first) setLineFocus({ key: first.key, field: first.categoryId ? "amount" : "category" });
  }

  function addLine() {
    const line = blankLine();
    set({ lines: [...draft.lines, line] });
    setLineFocus({ key: line.key, field: "category" });
  }

  /** Which category approving waits for: the first missing from a split's lines, or 0 for the transaction's own. -1 when none is missing. */
  function missingCategory(): number {
    if (!(account?.onBudget ?? true)) return -1;
    if (draft.split) return draft.lines.findIndex((l) => !l.categoryId && filledLines(draft).includes(l));
    return pickCategory && !draft.categoryId ? 0 : -1;
  }
  const chooseCategory = draft.split ? "Choose a category for each line first." : "Choose a category first.";

  const { problem, setProblem, askToFix } = useProblem(() => [
    missingCategory() < 0 ? null : chooseCategory,
    draftProblem(current(), accounts, currency),
  ]);

  /** Whether approving waits for a category. If so, says it and goes to the first missing. */
  function needsCategory(): boolean {
    const missing = missingCategory();
    if (missing < 0) return false;
    askToFix(chooseCategory);
    form.current?.querySelectorAll<HTMLInputElement>("[data-picker=category]")[missing]?.focus();
    return true;
  }

  async function save(approve = onApprove !== undefined) {
    // Before anything is saved, so the row stays open with its changes.
    if (approve && onApprove && needsCategory()) return;
    if (approve && onApprove && !dirty) {
      onApprove(draft.split ? null : draft.categoryId, false);
      onDone();
      return;
    }
    const next = current();
    const built = buildDraft(next, accounts, currency);
    if (!built.ok) {
      askToFix(built.problem);
      return;
    }
    setProblem(null);
    try {
      const added = await saving.save(next, built);
      if (onAdded) {
        onAdded(next, added);
        return;
      }
      if (approve && onApprove) onApprove(built.kind === "transfer" || next.split ? null : next.categoryId, true);
      onDone();
    } catch (error) {
      setProblem(errorMessage(error));
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    // Pickers handle their own Escape (closing the list) and stop it there.
    if (event.key === "Escape") {
      event.preventDefault();
      onDone();
    }
  }

  const field = compactInputClass;
  // In a narrow window the fields take two lines of the row's columns: the payee has the rest of the first, and the
  // category starts the second, after the account when a new transaction has one to choose.
  const at = narrow
    ? {
        payee: "col-start-2 col-span-4",
        account: "col-start-1 row-start-2",
        category: cx("row-start-2", showAccount && !t ? "col-start-2 col-span-2" : "col-start-1 col-span-3"),
        amount: "col-start-4 row-start-2",
        cleared: "col-start-5 row-start-2",
      }
    : // Where there's no Account column, it goes under the payee, as in the other rows.
      { account: "tight:order-last tight:col-start-2 tight:mt-1.5" };
  return (
    <form
      aria-label={t ? `Change ${labels.payee}` : "Add a transaction"}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void save();
      }}
      ref={form}
      onKeyDown={onKeyDown}
      className="-mx-2 my-1 rounded-control bg-raised/60 px-2 py-2 shadow-[0_0_0_2px_var(--color-ink)]"
    >
      <div style={fieldsStyle} className={cx("grid items-center gap-x-2.5", narrow && "gap-y-1.5", grid)}>
        <input
          type="date"
          aria-label="Date"
          required
          autoFocus={focus === "date"}
          value={draft.date}
          onChange={(e) => set({ date: e.target.value })}
          className={cx(field, "tabular px-1.5")}
        />
        {showAccount &&
          (t ? (
            <span {...clipped()} className="hidden truncate text-slate roomy:block">
              {account?.name}
            </span>
          ) : (
            <AccountSelect
              label="Account"
              compact
              className={at.account}
              accounts={accounts.filter((a) => !a.closed)}
              value={draft.accountId}
              onChange={(accountId) => set({ accountId })}
            />
          ))}
        {transfer ? (
          <span {...clipped()} className={cx("truncate px-2 text-slate", at.payee)}>
            {labels.payee}
          </span>
        ) : (
          <PayeeField
            planId={planId}
            compact
            value={draft.payee}
            onChange={(payee) => set({ payee })}
            onKnown={pickCategory ? (known) => void fillCategory(known) : undefined}
            autoFocus={focus === "payee"}
            className={at.payee}
          />
        )}
        {draft.split ? (
          <span className={cx("truncate text-slate", at.category)}>Split</span>
        ) : pickCategory ? (
          <CategoryPicker
            label="Category"
            hideLabel
            compact
            autoFocus={focus === "category"}
            className={at.category}
            groups={groups}
            value={draft.categoryId}
            onChange={(categoryId) => set({ categoryId })}
          />
        ) : (
          <span className={cx("truncate px-2 text-slate", at.category)}>{transfer ? "Transfer" : ""}</span>
        )}
        <TextField
          aria-label="Memo"
          value={draft.memo}
          onChange={(memo) => set({ memo })}
          autoFocus={focus === "memo" && !lineFocus}
          className="hidden roomy:block"
        >
          <Input autoComplete="off" placeholder="Memo" className={field} />
        </TextField>
        <TextField
          aria-label={draft.split ? "Total" : "Amount"}
          aria-describedby={transfer ? undefined : helpId}
          value={amountText}
          onChange={setAmountText}
          autoFocus={
            !lineFocus &&
            (focus === "amount" || (focus === "category" && !pickCategory) || (focus === "payee" && transfer))
          }
          className={at.amount}
        >
          <Input
            data-amount
            inputMode="decimal"
            autoComplete="off"
            placeholder={draft.split ? "Total" : "Amount"}
            onFocus={(e) => e.currentTarget.select()}
            className={cx(field, "tabular text-right font-semibold placeholder:font-normal")}
          />
        </TextField>
        <span className={cx("justify-self-end", at.cleared)}>
          {t ? (
            cleared
          ) : isScheduled(draft, today) ? null : (
            <ClearedToggle
              cleared={draft.cleared ? "cleared" : "uncleared"}
              description="the new transaction"
              onChange={(value) => set({ cleared: value })}
            />
          )}
        </span>
      </div>
      {draft.split && (
        <SplitFields
          lines={draft.lines}
          groups={groups}
          grid={grid}
          showAccount={showAccount}
          focus={lineFocus}
          onChange={(lines) => set({ lines })}
        />
      )}
      {!transfer && (
        <span id={helpId} className="sr-only">
          Start with a plus sign for money in, or a minus sign for money out.
        </span>
      )}

      {held && dirty && !problem && (
        <p role="status" className="mt-2 rounded-tab bg-approve px-3 py-2 text-small font-semibold">
          {t ? `Save or cancel the changes to ${labels.payee} first.` : "Add or cancel the new transaction first."}
        </p>
      )}

      {problem && (
        <p role="alert" className="mt-2 rounded-tab bg-needs px-3 py-2 text-small text-needs-text">
          {problem}
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-1">
        {!transfer && !draft.split && (account?.onBudget ?? true) && (
          <Button variant="quiet" size="small" onPress={split}>
            Split
          </Button>
        )}
        {draft.split && (
          <>
            <Button variant="quiet" size="small" isDisabled={draft.lines.length >= 50} onPress={addLine}>
              Add a line
            </Button>
            <Button variant="quiet" size="small" onPress={() => setDraft(stopSplit)}>
              Use one category
            </Button>
          </>
        )}
        <Button variant="quiet" size="small" onPress={() => onMore(current(), dirty)}>
          More details
        </Button>
        {draft.split && <SplitNote check={checkSplit(current(), currency)} className="ml-auto" />}
        <div className={cx("flex gap-2", draft.split ? "ml-3" : "ml-auto")}>
          <Button variant="secondary" size="small" onPress={onDone}>
            Cancel
          </Button>
          {onApprove ? (
            <>
              <Button
                variant="secondary"
                size="small"
                isDisabled={saving.pending || !dirty}
                onPress={() => void save(false)}
              >
                Save
              </Button>
              <Button variant="primary" size="small" type="submit" isDisabled={saving.pending}>
                {dirty ? "Save and approve" : "Approve"}
              </Button>
            </>
          ) : (
            <Button saves variant="primary" size="small" type="submit" isDisabled={saving.pending}>
              {t ? "Save" : isScheduled(draft, today) ? "Schedule" : "Add"}
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
