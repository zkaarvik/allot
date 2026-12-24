import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useState } from "react";
import {
  Button as AriaButton,
  Checkbox,
  Heading,
  Input,
  Label,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from "react-aria-components";
import { dayLabel } from "../../domain/dates";
import { cents } from "../../domain/money";
import { errorMessage } from "../lib/errorMessage";
import { useCurrency } from "../lib/planSettings";
import type { AccountSummary } from "../lib/plan";
import type { CategoryGroup, RegisterTransaction } from "../lib/register";
import { meQuery } from "../lib/queries";
import { repeatOptions } from "../lib/scheduled";
import { type SharedState, transactionSharedState, usePlanPair, useShareLines } from "../lib/sharing";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { ChoiceSelect } from "../ui/ChoiceSelect";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";
import { SheetClose, sheetFooter, Surface } from "../ui/Surface";
import { inputClass, labelClass } from "../ui/fieldStyles";
import { AccountSelect, AmountField, CategoryPicker, DateField } from "./fields";
import { PayeeField, useLastCategory } from "./PayeeField";
import { useWide } from "./rows";
import { RemoveIcon, SplitNote } from "./SplitRows";
import { useSaveDraft } from "./useSaveDraft";
import {
  blankLine,
  buildDraft,
  checkSplit,
  isScheduled,
  type SplitCheck,
  startSplit,
  stopSplit,
  type TransactionDraft,
} from "./transactionForm";

interface TransactionDialogProps {
  planId: string;
  /** The transaction to add or change; null when the dialog is closed. */
  draft: TransactionDraft | null;
  accounts: AccountSummary[];
  groups: CategoryGroup[];
  onClose: () => void;
  /** The saved transaction the draft came from, so it can be ticked as shared. */
  transaction?: RegisterTransaction | undefined;
  /**
   * For a transaction to approve: the dialog's main button saves any changes, then approves it. `saved`
   * says the category was saved with the changes; otherwise approving gives it the category. Its other button
   * only saves, and leaves it to approve.
   */
  onApprove?: ((categoryId: string | null, saved: boolean) => void) | undefined;
  /** For a transaction to approve: called when it's been given a category without being approved. */
  onCategorised?: ((categoryId: string) => void) | undefined;
}

/** Adds or changes a transaction, a split or a transfer (product plan §5.3). */
export function TransactionDialog({ draft, onClose, ...props }: TransactionDialogProps) {
  return (
    <Surface open={{ is: draft !== null, onClose }} width="max-w-[600px]">
      {draft && <TransactionForm {...props} initial={draft} onClose={onClose} />}
    </Surface>
  );
}

function TransactionForm({
  planId,
  initial,
  accounts,
  groups,
  onClose,
  transaction,
  onApprove,
  onCategorised,
}: Omit<TransactionDialogProps, "draft"> & { initial: TransactionDraft }) {
  const currency = useCurrency();
  const [draft, setDraft] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const today = useToday();
  const saving = useSaveDraft(planId, today);
  const fillCategory = useLastCategory<TransactionDraft>(planId, setDraft);
  const set = (change: Partial<TransactionDraft>) => setDraft((d) => ({ ...d, ...change }));

  const wide = useWide();
  const scheduled = draft.scheduledId !== null;
  const editing = draft.id !== null || scheduled;
  const toSchedule = isScheduled(draft, today);
  const transfer = draft.kind === "transfer";
  // Closed accounts can't take new transactions, but the one being changed stays in the list.
  const choices = accounts.filter((a) => !a.closed || a.id === initial.accountId || a.id === initial.toAccountId);
  const account = accounts.find((a) => a.id === draft.accountId);
  const toAccount = accounts.find((a) => a.id === draft.toAccountId);
  const noun = `${scheduled ? "scheduled " : ""}${transfer ? "transfer" : "transaction"}`;
  const crossesBudget = transfer && account && toAccount && account.onBudget !== toAccount.onBudget;
  const categorised = account?.onBudget ?? true;

  const pair = usePlanPair(planId);
  const shareLines = useShareLines(planId).save;
  const [savedShared, setSavedShared] = useState(() => transactionSharedState(transaction?.lines ?? []));
  const [shared, setShared] = useState(savedShared);
  /** Whether a new one can be shared as it's added. A scheduled one can't be until it's entered. */
  const sharesNew = pair !== null && !editing && !transfer && !toSchedule && categorised;
  const otherPlanId = pair && (pair.planAId === planId ? pair.planBId : pair.planAId);
  const otherPerson = useQuery(meQuery).data?.plans.find((p) => p.id === otherPlanId)?.personName ?? "the other plan";
  /** The lines the tick can change: not those already on a tab or settled. */
  const shareable = (transaction?.lines ?? [])
    .filter((l) => l.amount !== 0 && (l.shared === null || l.shared.state === "to_share"))
    .map((l) => l.id);

  async function run(write: () => Promise<unknown>) {
    setProblem(null);
    try {
      await write();
      onClose();
    } catch (error) {
      setProblem(errorMessage(error));
    }
  }

  async function saveShared() {
    // A new one is shared as it's added.
    if (!transaction || shared === savedShared) return;
    await shareLines(shareable, shared !== null);
    // Saving again after a problem doesn't tick it twice.
    setSavedShared(shared);
  }

  function save(approving = onApprove !== undefined) {
    const category = transfer || draft.split ? null : draft.categoryId;
    const unchanged = JSON.stringify(draft) === JSON.stringify(initial);
    if (onApprove && approving) {
      const needed = crossesBudget || (!transfer && !draft.split && categorised);
      if (needed && !draft.categoryId) {
        setProblem("Choose a category first.");
        return;
      }
      if (unchanged) {
        void run(async () => {
          await saveShared();
          onApprove(transfer ? draft.categoryId : category, false);
        });
        return;
      }
    }
    // One to approve opens with its suggested category filled in, which saving gives it.
    const categorising =
      !draft.split && draft.categoryId !== null && draft.categoryId !== (transaction?.lines[0]?.categoryId ?? null);
    if (onApprove && !approving && unchanged && !categorising) {
      void run(saveShared);
      return;
    }
    const built = buildDraft(draft, accounts, currency);
    if (!built.ok) {
      setProblem(built.problem);
      return;
    }
    void run(async () => {
      // First, while the lines are still the ones that were ticked.
      await saveShared();
      await saving.save(draft, built, sharesNew && shared !== null);
      if (approving) onApprove?.(category, true);
      else if (categorising && category) onCategorised?.(category);
    });
  }

  function remove() {
    void run(() => saving.remove(draft));
  }

  const amountField = (
    <AmountField
      label={draft.split ? "Total" : "Amount"}
      value={draft.amount}
      onChange={(amount) => set({ amount })}
      autoFocus={!wide && !editing}
      large={!wide && !editing}
    />
  );
  const payee = (
    <PayeeField
      planId={planId}
      value={draft.payee}
      onChange={(payee) => set({ payee })}
      onKnown={categorised && !draft.split ? (known) => void fillCategory(known) : undefined}
      autoFocus={!editing && wide}
    />
  );
  const direction = (
    <Segmented
      label="Direction"
      value={draft.direction}
      options={[
        ["outflow", "Money out"],
        ["inflow", "Money in"],
      ]}
      onChange={(direction) => set({ direction })}
    />
  );
  const category =
    categorised || transfer ? (
      <CategoryPicker
        label="Category"
        groups={groups}
        value={draft.categoryId}
        onChange={(categoryId) => set({ categoryId })}
      />
    ) : (
      <p className="text-small text-slate">
        {account?.name} is a tracking account, so its transactions don't have categories.
      </p>
    );

  /** The buttons and the problem they found. On a phone they stay in view above the keyboard. */
  const footer = (
    <div className={cx("flex flex-col gap-3", sheetFooter)}>
      {problem && (
        <p role="alert" className="rounded-control bg-needs px-3 py-2.5 text-needs-text">
          {problem}
        </p>
      )}
      {wide && onApprove && (
        <Button saves variant="primary" type="submit" isDisabled={saving.pending}>
          Save and approve
        </Button>
      )}
      <div className="flex flex-wrap items-center gap-2 sm:pt-1">
        {editing && (
          <Button
            saves
            variant="quiet"
            onPress={() => remove()}
            isDisabled={saving.pending}
            className="text-negative max-sm:-ml-3 max-sm:px-3"
          >
            Delete
          </Button>
        )}
        <div className="ml-auto flex gap-2 max-sm:flex-1">
          {/* A phone's sheet has a way to close it at the top. */}
          {wide && (
            <Button variant="secondary" onPress={onClose}>
              Cancel
            </Button>
          )}
          {onApprove && (
            <Button
              saves
              onPress={() => save(false)}
              isDisabled={saving.pending}
              className="max-sm:min-h-12 max-sm:flex-1"
            >
              Save
            </Button>
          )}
          {!(wide && onApprove) && (
            <Button
              saves
              variant="primary"
              type="submit"
              isDisabled={saving.pending}
              className={cx("max-sm:min-h-12", onApprove ? "max-sm:flex-2" : "max-sm:flex-1")}
            >
              {onApprove ? "Save and approve" : editing ? "Save" : toSchedule ? "Schedule" : "Add"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );

  const title = editing ? `Change the ${noun}` : `Add a ${noun}`;

  const kinds = (
    <Segmented
      label="Kind"
      value={draft.kind}
      options={[
        ["transaction", "Transaction"],
        ["transfer", "Transfer"],
      ]}
      onChange={(kind) => set({ kind, categoryId: null, split: false })}
    />
  );
  const reconciledNote = draft.reconciled && draft.cleared && (
    <p className="rounded-control bg-raised px-3 py-2 text-small text-slate">This {noun} is reconciled.</p>
  );
  const fromAndTo = (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <AccountSelect
          label="From"
          accounts={choices}
          value={draft.accountId}
          onChange={(accountId) => set({ accountId })}
          isDisabled={draft.id !== null}
        />
        <AccountSelect
          label="To"
          accounts={choices.filter((a) => a.id !== draft.accountId)}
          value={draft.toAccountId}
          onChange={(toAccountId) => set({ toAccountId })}
          isDisabled={draft.id !== null}
        />
      </div>
      {draft.id !== null && (
        <p className="-mt-2 text-small text-slate">To change the accounts, delete this transfer and add a new one.</p>
      )}
    </>
  );
  const date = (
    <DateField label={scheduled ? "Next date" : "Date"} value={draft.date} onChange={(date) => set({ date })} />
  );
  const splitLines = (
    <SplitLines
      draft={draft}
      groups={groups}
      check={checkSplit(draft, currency)}
      onChange={(lines) => set({ lines })}
      onStop={() => setDraft(stopSplit)}
    />
  );
  const splitButton = categorised && (
    <Button
      variant="quiet"
      size="small"
      className="justify-self-start max-sm:-ml-3.5 max-sm:self-start"
      onPress={() => setDraft(startSplit)}
    >
      {wide ? "Split" : "Split across categories"}
    </Button>
  );
  const memo = (
    <TextField value={draft.memo} onChange={(memo) => set({ memo })} className="flex flex-col gap-1">
      <Label className={labelClass}>Memo</Label>
      <Input autoComplete="off" className={inputClass} />
    </TextField>
  );
  const repeat = draft.id === null && (
    <ChoiceSelect
      label="Repeat"
      value={draft.repeat}
      options={repeatOptions}
      onChange={(repeat) => set({ repeat: repeat as TransactionDraft["repeat"] })}
      description={
        !toSchedule || scheduled
          ? undefined
          : draft.date > today
            ? "Waits in Upcoming until its date."
            : "Today's is entered now, the rest on their dates."
      }
    />
  );
  const sharedField = (sharesNew ||
    (transaction && pair && !transfer && categorised && (shareable.length > 0 || shared))) && (
    <SharedField state={shared} person={otherPerson} onChange={(on) => setShared(on ? "to_share" : null)} />
  );
  const clearedBox = !transfer && !toSchedule && (
    <TickBox isSelected={draft.cleared} onChange={(cleared) => set({ cleared })}>
      Cleared
    </TickBox>
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save();
  };

  if (!wide) {
    const amountAndDirection = (
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
        {amountField}
        {/* Its own box, so it lines up with the bottom of the amount. */}
        <div>{direction}</div>
      </div>
    );
    const accountAndDate = (
      <div className="grid grid-cols-2 gap-3 max-[22.5rem]:grid-cols-1">
        <AccountSelect
          label="Account"
          accounts={choices}
          value={draft.accountId}
          onChange={(accountId) => set({ accountId })}
        />
        {date}
      </div>
    );
    /** What's seldom needed is behind More details, except in a saved transaction opened to change it. */
    const all = showAll || (editing && !onApprove) || draft.split;
    return (
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          {onApprove && transaction ? (
            // The bank gave the rest, so it's only said: the category is what's left to choose.
            <div className="min-w-0 flex-1">
              <Heading slot="title" className="font-display text-title font-bold break-words">
                {transaction.transferAccountId ? "Transfer" : (transaction.payee ?? "No payee")}
              </Heading>
              <p className="text-small text-slate">
                <Money amount={cents(transaction.amount)} tone="flow" className="font-semibold" />,{" "}
                {dayLabel(transaction.date, today)}, {account?.name}
              </p>
            </div>
          ) : (
            <>
              <Heading slot="title" className={cx("font-display text-title font-bold", !editing && "sr-only")}>
                {title}
              </Heading>
              {!editing && kinds}
            </>
          )}
          <SheetClose />
        </div>
        {reconciledNote}
        {transfer ? (
          <>
            {!onApprove && amountField}
            {!onApprove && fromAndTo}
            {crossesBudget && category}
            {onApprove && !all ? null : (
              <>
                {onApprove && fromAndTo}
                {onApprove && amountField}
                {date}
              </>
            )}
            {all && memo}
            {all && repeat}
          </>
        ) : (
          <>
            {!onApprove && amountAndDirection}
            {!onApprove && payee}
            {draft.split ? splitLines : category}
            {sharedField}
            {onApprove && payee}
            {onApprove && memo}
            {(!onApprove || all) && accountAndDate}
            {all && onApprove && amountAndDirection}
            {all && !draft.split && splitButton}
            {all && !onApprove && memo}
            {all && repeat}
            {all && clearedBox}
          </>
        )}
        {!all && (
          <Button
            variant="quiet"
            size="small"
            aria-expanded={false}
            className="-ml-3.5 self-start text-slate"
            onPress={() => setShowAll(true)}
          >
            More details
          </Button>
        )}
        {footer}
      </form>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Heading slot="title" className="font-display text-title font-bold">
          {title}
        </Heading>
        {!editing && kinds}
      </div>
      {reconciledNote}
      {transfer ? (
        <>
          {fromAndTo}
          <div className="grid gap-3 sm:grid-cols-2">
            {date}
            {amountField}
          </div>
          {crossesBudget && category}
        </>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <AccountSelect
              label="Account"
              accounts={choices}
              value={draft.accountId}
              onChange={(accountId) => set({ accountId })}
            />
            {date}
          </div>
          {payee}
          {direction}
          {draft.split ? (
            <>
              <div className="sm:w-[170px] sm:self-end">{amountField}</div>
              {splitLines}
            </>
          ) : (
            <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_170px]">
              {category}
              {amountField}
              {splitButton}
            </div>
          )}
        </>
      )}
      {memo}
      {repeat}
      {sharedField}
      {clearedBox}
      {footer}
    </form>
  );
}

function TickBox({
  children,
  ...props
}: {
  isSelected: boolean;
  isDisabled?: boolean;
  onChange: (on: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Checkbox
      {...props}
      className="group flex min-h-9 items-center gap-2.5 self-start outline-none data-disabled:opacity-60 max-sm:min-h-11"
    >
      <span
        aria-hidden="true"
        className="grid size-5 flex-none place-items-center rounded-[6px] border-2 border-ink group-data-focus-visible:outline-2 group-data-focus-visible:outline-offset-2 group-data-focus-visible:outline-focus group-data-selected:bg-ink group-data-selected:text-on-ink"
      >
        {props.isSelected && (
          <svg viewBox="0 0 16 16" className="size-3.5">
            <path
              d="M3 8.5 6.5 12 13 4.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </span>
      {children}
    </Checkbox>
  );
}

/**
 * Whether a transaction is shared (product plan §6.1). Like the rest of the form, it waits for the save. One on a
 * tab or settled can't be unticked here, so it says what to do first.
 */
function SharedField({
  state,
  person,
  onChange,
}: {
  state: SharedState | null;
  person: string;
  onChange: (shared: boolean) => void;
}) {
  const locked = state === "on_tab" || state === "settled";
  return (
    <div>
      <TickBox isSelected={state !== null} isDisabled={locked} onChange={onChange}>
        Shared with {person}
      </TickBox>
      {locked && (
        <p className="text-small text-slate">
          {state === "on_tab"
            ? "On a tab. To unshare it, take it off the tab on the Settle up screen first."
            : "Settled. To change it, undo the settlement first."}
        </p>
      )}
    </div>
  );
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  return (
    <ToggleButtonGroup
      aria-label={label}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[value]}
      onSelectionChange={(keys) => {
        const [key] = [...keys];
        if (key !== undefined) onChange(String(key) as T);
      }}
      className="flex gap-1 self-start rounded-nav bg-track p-1"
    >
      {options.map(([id, text]) => (
        <ToggleButton
          key={id}
          id={id}
          className="min-h-9 cursor-default rounded-tab px-3.5 font-semibold text-ink outline-none data-focus-visible:outline-2 data-focus-visible:outline-focus data-selected:bg-raised"
        >
          {text}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

interface SplitLinesProps {
  draft: TransactionDraft;
  groups: CategoryGroup[];
  check: SplitCheck;
  onChange: (lines: TransactionDraft["lines"]) => void;
  /** Goes back to one category for the whole transaction. */
  onStop: () => void;
}

/** The lines of a split, checked against the total typed above them. */
function SplitLines({ draft, groups, check, onChange, onStop }: SplitLinesProps) {
  const lines = draft.lines;
  const change = (key: string, part: Partial<TransactionDraft["lines"][number]>) =>
    onChange(lines.map((l) => (l.key === key ? { ...l, ...part } : l)));
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className={cx(labelClass, "mb-1")}>Split across categories</legend>
      {lines.map((line, index) => (
        <div
          key={line.key}
          className="grid grid-cols-[minmax(0,1fr)_120px_40px] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_120px_40px]"
        >
          <CategoryPicker
            label={`Category for line ${index + 1}`}
            hideLabel
            groups={groups}
            value={line.categoryId}
            onChange={(categoryId) => change(line.key, { categoryId })}
          />
          <TextField
            value={line.memo}
            onChange={(memo) => change(line.key, { memo })}
            aria-label={`Memo for line ${index + 1}`}
            className="hidden sm:block"
          >
            <Input autoComplete="off" placeholder="Memo" className={inputClass} />
          </TextField>
          <AmountField
            label={`Amount for line ${index + 1}`}
            hideLabel
            value={line.amount}
            onChange={(amount) => change(line.key, { amount })}
          />
          <AriaButton
            aria-label={`Remove line ${index + 1}`}
            isDisabled={lines.length <= 1}
            onPress={() => onChange(lines.filter((l) => l.key !== line.key))}
            className="grid size-10 place-items-center rounded-tab text-slate outline-none data-disabled:opacity-40 data-focus-visible:outline-2 data-focus-visible:outline-focus data-hovered:bg-raised"
          >
            <RemoveIcon />
          </AriaButton>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-x-1 gap-y-2">
        <Button
          variant="quiet"
          size="small"
          isDisabled={lines.length >= 50}
          onPress={() => onChange([...lines, blankLine()])}
        >
          Add a line
        </Button>
        <Button variant="quiet" size="small" onPress={onStop}>
          Use one category
        </Button>
        <SplitNote check={check} className="ml-auto" />
      </div>
    </fieldset>
  );
}
