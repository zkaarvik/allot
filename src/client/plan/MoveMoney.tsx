import {
  createContext,
  type FormEvent,
  memo,
  type ReactElement,
  type ReactNode,
  useContext,
  useId,
  useRef,
  useState,
} from "react";
import { Dialog, DialogTrigger, Input, Label, ListBox, ListBoxItem, TextField } from "react-aria-components";
import { notAnAmount, parseAmount } from "../../domain/amountInput";
import { type Cents, amountText, cents, formatMoney } from "../../domain/money";
import { useCurrency } from "../lib/planSettings";

import type { MonthCategory } from "../lib/plan";
import { useWide } from "../accounts/rows";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";
import { Popover } from "../ui/Popover";
import { Surface, SurfaceTitle } from "../ui/Surface";
import { sourcesFirst } from "./moveSources";

/** Where money comes from or goes to: a category, or the plan's money waiting for a job. */
export type Pot = { kind: "waiting" } | { kind: "category"; category: MonthCategory };

export interface MoveRequest {
  /** The side that's already known. The person picks the other one from the list. */
  fixed: Pot;
  /** Whether `fixed` gives the money ("from") or receives it ("to"). */
  direction: "from" | "to";
  /** The amount to start with, such as the overspent amount. */
  amount: Cents;
}

interface MoveMoneyProps {
  request: MoveRequest;
  categories: MonthCategory[];
  waiting: Cents;
  onMove: (from: Pot, to: Pot, amount: Cents) => void;
  /** The control that opens the popover. */
  children: ReactElement;
}

function potName(pot: Pot) {
  return pot.kind === "waiting" ? "Waiting for a job" : pot.category.name;
}

function title({ fixed, direction }: MoveRequest) {
  if (fixed.kind === "waiting") return direction === "from" ? "Assign money" : "Take money back";
  if (direction === "to")
    return fixed.category.available < 0 ? `Cover ${fixed.category.name}` : `Move money to ${fixed.category.name}`;
  return `Move money from ${fixed.category.name}`;
}

/**
 * Moves money in one step: the amount is filled in, and choosing the other category moves it
 * (product plan §5.1: cover overspending, move money between any two categories). Any amount is allowed, so what the
 * side giving the money will be left with shows before that. On a phone it's a sheet.
 */
export function MoveMoney({ children, ...form }: MoveMoneyProps) {
  return <MoveOpener form={(close) => <MoveForm {...form} close={close} />}>{children}</MoveOpener>;
}

/** What a row's `MoveFromRow` moves, read only once it's open. */
export const RowMove = createContext<Omit<MoveMoneyProps, "children"> | null>(null);

function RowMoveForm({ close }: { close: () => void }) {
  const move = useContext(RowMove);
  return move && <MoveForm {...move} close={close} />;
}

/**
 * `MoveMoney` for a table's rows. What it moves comes from `RowMove`, so new figures don't draw a row's control and
 * its popover again, which is most of the work of changing month. For that, `children` has to stay the same element.
 */
export const MoveFromRow = memo(function MoveFromRow({ children }: { children: ReactElement }) {
  return <MoveOpener form={(close) => <RowMoveForm close={close} />}>{children}</MoveOpener>;
});

/** The control, and the popover or sheet it opens, which has the form. */
function MoveOpener({ form, children }: { form: (close: () => void) => ReactNode; children: ReactElement }) {
  const wide = useWide();
  if (!wide) {
    return (
      <DialogTrigger>
        {children}
        <Surface>{form}</Surface>
      </DialogTrigger>
    );
  }
  return (
    <DialogTrigger>
      {children}
      <Popover
        placement="bottom end"
        offset={6}
        className="w-[min(340px,calc(100vw-24px))] rounded-panel bg-chalk p-3 text-ink shadow-pop outline-none data-entering:animate-[pop_160ms_var(--ease-settle)]"
      >
        <Dialog className="outline-none">{({ close }) => form(close)}</Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function MoveForm({
  request,
  categories,
  waiting,
  onMove,
  close,
}: Omit<MoveMoneyProps, "children"> & { close: () => void }) {
  const currency = useCurrency();
  const [text, setText] = useState(() => amountText(request.amount, currency));
  const [problem, setProblem] = useState<string | null>(null);
  const fixedId = request.fixed.kind === "category" ? request.fixed.category.id : null;

  const typed = parseAmount(text, request.amount, currency);
  /** What a side with `available` has after giving the amount typed, or null while that isn't an amount to move. */
  const leftOf = (available: Cents) => (typed === null || typed <= 0 ? null : cents(available - typed));

  const pots: { id: string; pot: Pot; available: Cents }[] = [
    ...(request.fixed.kind === "waiting"
      ? []
      : [{ id: "waiting", pot: { kind: "waiting" } as Pot, available: waiting }]),
    ...categories
      .filter((c) => c.id !== fixedId)
      .map((c) => ({ id: c.id, pot: { kind: "category" as const, category: c }, available: c.available })),
  ];
  // By the amount asked for, not the one being typed, so the list doesn't move under the pointer.
  const options = request.direction === "to" ? sourcesFirst(pots, request.amount) : pots;

  function amount(): Cents | null {
    if (typed === null && text.trim() !== "") {
      setProblem(
        `${notAnAmount(text, request.amount, currency)} Type one such as ${amountText(cents(1250), currency)}.`,
      );
      return null;
    }
    if (typed === null || typed <= 0) {
      setProblem(`Type an amount above ${formatMoney(cents(0), currency)}.`);
      return null;
    }
    setProblem(null);
    return typed;
  }

  function choose(id: string) {
    const option = options.find((o) => o.id === id);
    const value = amount();
    if (!option || value === null) return;
    if (request.direction === "from") onMove(request.fixed, option.pot, value);
    else onMove(option.pot, request.fixed, value);
    close();
  }

  const wide = useWide();
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  /** Enter in the amount goes on to the list, where Enter moves the money. */
  function submit(e: FormEvent) {
    e.preventDefault();
    if (amount() !== null) list.current?.focus();
  }

  const taking = request.direction === "to";
  const fixedLeft = taking
    ? null
    : leftOf(request.fixed.kind === "waiting" ? waiting : cents(request.fixed.category.available));

  return (
    // Without the browser's own checks, which would stop Enter after a problem, even once the amount is right.
    <form noValidate onSubmit={submit} className="flex flex-col gap-3 sm:gap-2">
      <SurfaceTitle>{title(request)}</SurfaceTitle>
      <TextField value={text} onChange={setText} isInvalid={problem !== null} className="flex flex-col gap-1">
        <Label className="text-small font-semibold text-slate">Amount</Label>
        <Input
          // On a phone the amount is usually right as it is, and the keyboard would cover the list.
          autoFocus={wide}
          inputMode="decimal"
          autoComplete="off"
          onFocus={(e) => e.currentTarget.select()}
          className="tabular h-11 sm:h-9 rounded-control border-2 border-transparent bg-raised px-3 text-right font-display text-title font-bold outline-none focus:border-ink data-invalid:border-brick"
        />
        {problem && <p className="text-small text-negative">{problem}</p>}
      </TextField>
      {!taking && (
        // Keeps its line while there's no amount, so the list doesn't move under the pointer.
        <p aria-live="polite" className="min-h-[1lh] text-right text-small text-slate">
          {fixedLeft !== null &&
            (request.fixed.kind === "waiting" ? (
              <>
                <FixedLeft amount={fixedLeft} /> will be left waiting for a job
              </>
            ) : (
              <>
                {request.fixed.category.name} will be left with <FixedLeft amount={fixedLeft} />
              </>
            ))}
        </p>
      )}
      <div className="flex flex-col gap-1">
        <div className="flex items-end justify-between gap-3 text-small text-slate">
          <span id={listId} className="min-w-0 flex-1 font-semibold">
            {taking ? "From" : "To"}
          </span>
          {taking && (
            <>
              <span aria-hidden="true">Available</span>
              <span aria-hidden="true" className={leftWidth}>
                Will be left
              </span>
            </>
          )}
        </div>
        <ListBox
          ref={list}
          aria-labelledby={listId}
          items={options}
          selectionMode="none"
          onAction={(key) => choose(String(key))}
          className="-mx-2 overflow-y-auto outline-none sm:max-h-[280px]"
        >
          {(option) => (
            <ListBoxItem
              id={option.id}
              textValue={potName(option.pot)}
              className={cx(
                "flex min-h-12 sm:min-h-8 cursor-default items-center justify-between gap-3 rounded-tab px-2 outline-none",
                "data-hovered:bg-raised data-focused:bg-raised data-focus-visible:outline-2 data-focus-visible:-outline-offset-2 data-focus-visible:outline-focus",
                option.pot.kind === "waiting" && "font-semibold",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{potName(option.pot)}</span>
              <Money amount={option.available} tone="balance" className="text-small text-slate" />
              {taking && <Left amount={leftOf(option.available)} />}
            </ListBoxItem>
          )}
        </ListBox>
      </div>
    </form>
  );
}

/** What the side already known will be left with, in the sentence under the amount. */
function FixedLeft({ amount }: { amount: Cents }) {
  return <Money amount={amount} tone="balance" className={cx("font-semibold", amount >= 0 && "text-ink")} />;
}

/** Room for −$99,999.99, so the amounts line up under their heading. */
const leftWidth = "min-w-20 flex-none text-right";

/** What a category in the list will be left with, under "Will be left". */
function Left({ amount }: { amount: Cents | null }) {
  return (
    <span className={cx(leftWidth, "text-small")}>
      {amount !== null && (
        <>
          <span className="sr-only">will be left with </span>
          <Money amount={amount} tone="balance" className="font-semibold" />
        </>
      )}
    </span>
  );
}
