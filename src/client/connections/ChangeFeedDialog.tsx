import { type FormEvent, useState } from "react";
import { dayLabel } from "../../domain/dates";
import { DateField } from "../accounts/fields";
import type { useFeed } from "../accounts/useLinkActions";
import type { BankAccount } from "../lib/connections";
import type { AccountSummary } from "../lib/plan";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { AppDialog } from "../ui/Dialog";

interface ChangeFeedDialogProps {
  bank: BankAccount;
  /** The account its transactions go to now. */
  from: AccountSummary | undefined;
  /** The account chosen instead; null when the dialog is closed. */
  to: AccountSummary | null;
  change: ReturnType<typeof useFeed>;
  onClose: () => void;
}

/** Asks from which date a bank account's transactions go to another account, as when it's first linked. */
export function ChangeFeedDialog({ to, ...props }: ChangeFeedDialogProps) {
  return (
    <AppDialog
      isOpen={to !== null}
      onClose={props.onClose}
      title={to ? `Send ${props.bank.name} transactions to ${to.name}` : ""}
    >
      {to && <ChangeFeedForm to={to} {...props} />}
    </AppDialog>
  );
}

function ChangeFeedForm({ bank, from, to, change, onClose }: ChangeFeedDialogProps & { to: AccountSummary }) {
  const today = useToday();
  const [date, setDate] = useState(today);

  function submit(event: FormEvent) {
    event.preventDefault();
    change.mutate({ bank, feed: to.id, accountName: to.name, from: date }, { onSuccess: onClose });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {/* An account from YNAB: Allot knows where YNAB's data ends, so there's no date to choose. */}
      {to.bankFrom ? (
        <p>From {dayLabel(to.bankFrom, today)}, matched with what came from YNAB.</p>
      ) : (
        <DateField label="Transactions from" value={date} max={today} onChange={setDate} />
      )}
      <p className="text-small text-slate">
        {from
          ? `Transactions already in ${from.name} stay there.`
          : "Transactions you already entered are matched, not added again."}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" isDisabled={change.isPending}>
          {change.isPending ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}
