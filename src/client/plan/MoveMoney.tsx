import { type FormEvent, type ReactElement, useId, useState } from "react";
import { Dialog, DialogTrigger, Input, Label, ListBox, ListBoxItem, TextField } from "react-aria-components";
import { parseAmount } from "../../domain/amountInput";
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
 * (product plan §5.1: cover overspending, move money between any two categories). On a phone it's a sheet.
 */
export function MoveMoney({ request, categories, waiting, onMove, children }: MoveMoneyProps) {
  const wide = useWide();
  const form = (close: () => void) => (
    <MoveForm
      request={request}
      categories={categories}
      waiting={waiting}
      onMove={(from, to, amount) => {
        onMove(from, to, amount);
        close();
      }}
    />
  );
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

function MoveForm({ request, categories, waiting, onMove }: Omit<MoveMoneyProps, "children">) {
  const currency = useCurrency();
  const [text, setText] = useState(() => amountText(request.amount, currency));
  const [problem, setProblem] = useState<string | null>(null);
  const fixedId = request.fixed.kind === "category" ? request.fixed.category.id : null;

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
    const parsed = parseAmount(text, request.amount, currency);
    if (parsed === null || parsed <= 0) {
      setProblem(`Type an amount above ${formatMoney(cents(0), currency)}.`);
      return null;
    }
    setProblem(null);
    return parsed;
  }

  function choose(id: string) {
    const option = options.find((o) => o.id === id);
    const value = amount();
    if (!option || value === null) return;
    if (request.direction === "from") onMove(request.fixed, option.pot, value);
    else onMove(option.pot, request.fixed, value);
  }

  const wide = useWide();
  const listId = useId();
  const listLabel = request.direction === "from" ? "To" : "From";

  return (
    <form onSubmit={(e: FormEvent) => e.preventDefault()} className="flex flex-col gap-3 sm:gap-2">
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
      <div className="flex flex-col gap-1">
        <span id={listId} className="text-small font-semibold text-slate">
          {listLabel}
        </span>
        <ListBox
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
                "data-hovered:bg-raised data-focused:bg-raised data-focus-visible:outline-2 data-focus-visible:outline-focus",
                option.pot.kind === "waiting" && "font-semibold",
              )}
            >
              <span className="min-w-0 truncate">{potName(option.pot)}</span>
              <Money amount={option.available} tone="balance" className="text-small text-slate" />
            </ListBoxItem>
          )}
        </ListBox>
      </div>
    </form>
  );
}
