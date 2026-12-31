import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { notAnAmount, parseAmount } from "../../domain/amountInput";
import { dayLabel } from "../../domain/dates";
import { amountText, cents } from "../../domain/money";
import { todayIn } from "../../domain/months";
import { errorMessage } from "../lib/errorMessage";
import type { AccountSummary } from "../lib/plan";
import { useFormatMoney, usePlanSettings } from "../lib/planSettings";
import { type ReconcileView, reconcileQuery, toCheckOff, useReconcile } from "../lib/reconcile";
import { registerQuery, type RegisterTransaction, useSetCleared } from "../lib/register";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { ClearedToggle } from "../ui/ClearedToggle";
import { AppDialog } from "../ui/Dialog";
import { Money } from "../ui/Money";
import { AmountField } from "./fields";
import { accountKindOptions } from "./KindSelect";
import { owedBalance, owedText, startsInCredit } from "./owedBalance";

/** Compares an account with its bank, then marks what the bank has cleared as reconciled (product plan §5.3). */
export function ReconcileDialog({
  planId,
  account,
  accounts,
  isOpen,
  onClose,
}: {
  planId: string;
  account: AccountSummary;
  accounts: AccountSummary[];
  isOpen: boolean;
  onClose: () => void;
}) {
  return (
    <AppDialog isOpen={isOpen} onClose={onClose} title={`Reconcile ${account.name}`} size="medium">
      {isOpen && <Loaded planId={planId} account={account} accounts={accounts} onClose={onClose} />}
    </AppDialog>
  );
}

interface FormProps {
  planId: string;
  account: AccountSummary;
  accounts: AccountSummary[];
  onClose: () => void;
}

function Loaded(props: FormProps) {
  const view = useQuery(reconcileQuery(props.planId, props.account.id));
  if (view.isError && !view.data) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-negative">{view.error.message}</p>
        <Button onPress={() => void view.refetch()}>Load the balances again</Button>
      </div>
    );
  }
  if (!view.data) return <div aria-busy="true" className="h-[220px]" />;
  return <ReconcileForm {...props} view={view.data} />;
}

function ReconcileForm({ planId, account, accounts, onClose, view }: FormProps & { view: ReconcileView }) {
  const { currency, timeZone } = usePlanSettings();
  const money = useFormatMoney();
  const today = useToday();
  const reconcile = useReconcile(planId, account.id);
  // Money owed is a balance below zero in Allot, and usually a positive number on a statement.
  const owed = accountKindOptions.find((k) => k.id === account.kind)?.owed ?? false;
  const shown = (balance: number) => cents(owed ? Math.abs(balance) : balance);
  const [text, setText] = useState(() => (view.bank ? amountText(shown(view.bank.balance), currency) : ""));
  // Which way round the amount is. Marking transactions cleared here doesn't change it, so it never turns around
  // under what's typed.
  const [inCredit, setInCredit] = useState(() => owed && startsInCredit(view));
  const amountInput = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const typed = text.trim() === "" ? null : parseAmount(text, cents(0), currency);
  const balance = typed === null ? null : owed ? owedBalance(typed, inCredit) : typed;
  const difference = balance === null ? null : cents(balance - view.clearedBalance);
  const matches = difference === 0;

  async function save(adjust: boolean) {
    if (balance === null) {
      setProblem(
        text.trim() === ""
          ? "Type the balance from the bank."
          : `${notAnAmount(text, cents(0), currency)} Type one such as ${amountText(cents(125000), currency)}.`,
      );
      return;
    }
    if (!matches && !adjust) {
      setProblem("The balances don't match.");
      return;
    }
    setProblem(null);
    try {
      await reconcile.run({ balance, clearedBalance: view.clearedBalance, adjust });
      onClose();
    } catch (error) {
      setProblem(errorMessage(error));
    }
  }

  const balanceText = (value: number) => (owed ? owedText(cents(value), money) : money(cents(value)));
  const day = (at: number) => dayLabel(todayIn(timeZone, at), today);
  const figure = "flex items-baseline justify-between gap-3 border-t border-rule py-2 first:border-t-0";
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void save(false);
      }}
      className="flex flex-col gap-4"
    >
      <p className="text-slate">
        Type the balance your bank shows. If it matches the cleared balance here, your cleared transactions are marked
        reconciled.
        {view.lastReconciledAt !== null &&
          ` Last reconciled ${day(view.lastReconciledAt)}${view.lastReconciledBalance === null ? "" : ` at ${balanceText(view.lastReconciledBalance)}`}.`}
      </p>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <AmountField
            ref={amountInput}
            label={
              !owed
                ? "Balance from the bank"
                : inCredit
                  ? "Amount owed to you, from the bank"
                  : "Amount owed, from the bank"
            }
            value={text}
            onChange={(value) => {
              setText(value);
              setProblem(null);
            }}
            autoFocus
          />
          {view.bank && (
            <p className="text-small text-slate">
              {view.bank.name} gave {money(shown(view.bank.balance))}
              {owed && view.bank.balance > 0 && " as owed to you"}
              {view.bank.at !== null && ` on ${day(view.bank.at)}`}.
            </p>
          )}
        </div>
        <dl>
          <div className={figure}>
            <dt className="text-slate">Cleared balance</dt>
            <dd className="tabular text-right font-semibold">{balanceText(view.clearedBalance)}</dd>
          </div>
          <div className={figure}>
            <dt className="text-slate">Difference</dt>
            <dd aria-live="polite">
              {difference === null ? (
                <span className="text-slate">Type a balance</span>
              ) : matches ? (
                <span className="font-semibold text-inflow">The balances match</span>
              ) : (
                <Money amount={difference} className="font-semibold" />
              )}
            </dd>
          </div>
        </dl>
      </div>

      <NotCleared planId={planId} accountId={account.id} accounts={accounts} today={today} />

      {view.toApprove > 0 && (
        <p className="text-small text-slate">
          {view.toApprove === 1
            ? "1 cleared transaction to approve"
            : `${view.toApprove} cleared transactions to approve`}{" "}
          won't be marked.
        </p>
      )}
      {problem && (
        <p role="alert" className="rounded-control bg-needs px-3 py-2.5 text-needs-text">
          {problem}
        </p>
      )}

      {difference !== null && !matches && (
        <div className="flex flex-col items-start gap-2 rounded-control bg-raised px-3 py-2.5">
          <p className="text-small text-slate">
            An adjustment of {money(difference)} makes the balances match.
            {account.onBudget &&
              (difference < 0 ? " The money comes out of Waiting for a job." : " The money goes to Waiting for a job.")}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button saves variant="outline" size="small" isDisabled={reconcile.pending} onPress={() => void save(true)}>
              Adjust and reconcile
            </Button>
            {/* Only here, because a balance that matches is already the right way round. */}
            {owed && balance !== 0 && (
              <Button
                variant="quiet"
                size="small"
                isDisabled={reconcile.pending}
                onPress={() => {
                  setInCredit(!inCredit);
                  setProblem(null);
                  // The button goes away if the balances now match, so the focus goes back to the amount.
                  amountInput.current?.focus();
                }}
              >
                {inCredit ? "Change to owed by you" : "Change to owed to you"}
              </Button>
            )}
          </div>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        {/* Without a balance it can be pressed, to say what's wrong with what's typed. */}
        <Button
          saves
          variant="primary"
          type="submit"
          isDisabled={reconcile.pending || (difference !== null && !matches)}
        >
          {view.toReconcile === 0
            ? "Reconcile"
            : view.toReconcile === 1
              ? "Reconcile 1 transaction"
              : `Reconcile ${view.toReconcile.toLocaleString("en-CA")} transactions`}
        </Button>
      </div>
    </form>
  );
}

/**
 * What isn't cleared yet, to mark as cleared when it's on the statement. One marked stays, ticked, until the dialog
 * closes, so a wrong press can be put right.
 */
function NotCleared({
  planId,
  accountId,
  accounts,
  today,
}: {
  planId: string;
  accountId: string;
  accounts: AccountSummary[];
  today: string;
}) {
  const query = registerQuery(planId, accountId, { status: "uncleared" });
  const open = useInfiniteQuery(query);
  const setCleared = useSetCleared(planId);
  const [marked, setMarked] = useState<RegisterTransaction[]>([]);
  const rows = toCheckOff(open.data?.pages.flatMap((p) => p.transactions) ?? [], marked);
  if (rows.length === 0) return null;
  function mark(t: RegisterTransaction, cleared: boolean) {
    if (cleared) setMarked((before) => [...before.filter((m) => m.id !== t.id), t]);
    setCleared(t, cleared, cleared ? {} : { backIn: { queryKey: query.queryKey, transaction: t } });
  }
  const name = (t: RegisterTransaction) =>
    t.transferAccountId
      ? `Transfer ${t.amount < 0 ? "to" : "from"} ${accounts.find((a) => a.id === t.transferAccountId)?.name ?? "another account"}`
      : (t.payee ?? "No payee");
  return (
    <section aria-label="Not cleared">
      <h3 className="text-small font-semibold text-slate">Not cleared yet</h3>
      <ul className="mt-1 max-h-[240px] overflow-y-auto">
        {rows.map((t) => (
          <li
            key={t.id}
            className="grid grid-cols-[70px_minmax(0,1fr)_auto_36px] items-center gap-2 border-t border-rule first:border-t-0"
          >
            <span className="tabular text-slate">{dayLabel(t.date, today)}</span>
            <span className="truncate">{name(t)}</span>
            <Money amount={cents(t.amount)} tone="flow" className="text-right font-semibold" />
            <ClearedToggle
              cleared={t.cleared}
              description={`${name(t)}, ${dayLabel(t.date, today)}`}
              onChange={(value) => mark(t, value)}
            />
          </li>
        ))}
        {open.hasNextPage && (
          <li className="border-t border-rule py-1">
            <Button
              variant="quiet"
              size="small"
              isDisabled={open.isFetchingNextPage}
              onPress={() => void open.fetchNextPage()}
            >
              Show earlier transactions
            </Button>
          </li>
        )}
      </ul>
    </section>
  );
}
