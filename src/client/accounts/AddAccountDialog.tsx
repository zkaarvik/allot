import { type FormEvent, useState } from "react";
import { Input, Label, TextField } from "react-aria-components";
import { parseAmount } from "../../domain/amountInput";
import { amountText, cents } from "../../domain/money";
import { errorMessage } from "../lib/errorMessage";
import { useCurrency } from "../lib/planSettings";

import type { AccountKind } from "../../db/schema";
import { useAccountWrites } from "../lib/manage";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { AppDialog } from "../ui/Dialog";
import { inputClass, labelClass } from "../ui/fieldStyles";
import { AmountField, DateField } from "./fields";
import { accountKindOptions, KindSelect } from "./KindSelect";

/** Adds an account with its balance today, or on the date it starts from. */
export function AddAccountDialog({
  planId,
  isOpen,
  onClose,
  onAdded,
}: {
  planId: string;
  isOpen: boolean;
  onClose: () => void;
  onAdded?: (accountId: string) => void;
}) {
  return (
    <AppDialog isOpen={isOpen} onClose={onClose} title="Add an account">
      <AccountForm planId={planId} onClose={onClose} onAdded={onAdded} />
    </AppDialog>
  );
}

function AccountForm({
  planId,
  onClose,
  onAdded,
}: {
  planId: string;
  onClose: () => void;
  onAdded?: (accountId: string) => void;
}) {
  const currency = useCurrency();
  const today = useToday();
  const [name, setName] = useState("");
  const [kindId, setKindId] = useState<AccountKind>("chequing");
  const [onBudget, setOnBudget] = useState(true);
  const [balance, setBalance] = useState("");
  const [date, setDate] = useState(today);
  const [problem, setProblem] = useState<string | null>(null);
  const writes = useAccountWrites(planId);
  const kind = accountKindOptions.find((k) => k.id === kindId) ?? accountKindOptions[0]!;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setProblem("Give the account a name, such as Vancity chequing.");
    const amount = balance.trim() === "" ? cents(0) : parseAmount(balance, cents(0), currency);
    if (amount === null)
      return setProblem(
        `"${balance.trim()}" isn't an amount. Type one such as ${amountText(cents(125000), currency)}.`,
      );
    if (!date) return setProblem("Choose the date of the balance.");
    setProblem(null);
    try {
      const result = await writes.create.run({
        name: name.trim(),
        kind: kindId,
        onBudget: kindId === "credit_card" ? true : kind.budget && onBudget,
        // Money owed is a negative balance.
        startingBalance: kind.owed ? -Math.abs(amount) : amount,
        date,
      });
      onClose();
      onAdded?.(result.value.id);
    } catch (error) {
      setProblem(errorMessage(error));
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <TextField value={name} onChange={setName} autoFocus className="flex flex-col gap-1">
        <Label className={labelClass}>Account name</Label>
        <Input autoComplete="off" maxLength={100} placeholder="Vancity chequing" className={inputClass} />
      </TextField>
      <KindSelect label="Type" value={kindId} onChange={setKindId} />
      {kind.budget && kindId !== "credit_card" && (
        <Checkbox
          isSelected={onBudget}
          onChange={setOnBudget}
          description={
            onBudget
              ? "You can assign this money to categories."
              : "Counts toward net worth, but you can't assign the money."
          }
        >
          Budget account
        </Checkbox>
      )}
      <div className="grid grid-cols-2 gap-3">
        <AmountField label={kind.owed ? "Amount owed" : "Balance"} value={balance} onChange={setBalance} />
        <DateField label="Balance date" value={date} onChange={setDate} />
      </div>
      {kindId === "credit_card" && (
        <p className="text-small text-slate">What you already owe is taken from the money you can assign.</p>
      )}
      {problem && (
        <p role="alert" className="text-negative">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" isDisabled={writes.create.pending}>
          Add
        </Button>
      </div>
    </form>
  );
}
