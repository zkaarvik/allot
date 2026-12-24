import type { AccountKind } from "../../db/schema";
import { ChoiceSelect } from "../ui/ChoiceSelect";

export interface KindOption {
  id: AccountKind;
  name: string;
  /** A budget kind; the others are tracking accounts. */
  budget: boolean;
  /** Balances are money owed, so they're negative. */
  owed: boolean;
}

/** Account kinds as people say them, budget kinds first (product plan §4.1). */
export const accountKindOptions: KindOption[] = [
  { id: "chequing", name: "Chequing", budget: true, owed: false },
  { id: "savings", name: "Savings", budget: true, owed: false },
  { id: "cash", name: "Cash", budget: true, owed: false },
  { id: "credit_card", name: "Credit card", budget: true, owed: true },
  { id: "line_of_credit", name: "Line of credit", budget: false, owed: true },
  { id: "investment", name: "Investment (RRSP, TFSA, FHSA and others)", budget: false, owed: false },
  { id: "mortgage", name: "Mortgage", budget: false, owed: true },
  { id: "loan", name: "Loan", budget: false, owed: true },
  { id: "other_asset", name: "Other asset", budget: false, owed: false },
  { id: "other_liability", name: "Other debt", budget: false, owed: true },
];

/** A choice of account kind. `options` defaults to every kind. */
export function KindSelect({
  label,
  value,
  onChange,
  options = accountKindOptions,
  hideLabel = false,
  ...props
}: {
  label: string;
  value: AccountKind;
  onChange: (kind: AccountKind) => void;
  options?: KindOption[];
  hideLabel?: boolean;
  isDisabled?: boolean;
  className?: string;
}) {
  return (
    <ChoiceSelect
      label={label}
      labelClassName={hideLabel ? "sr-only" : ""}
      value={value}
      onChange={(id) => onChange(id as AccountKind)}
      options={options.map((k) => ({ id: k.id, name: k.name, note: k.budget ? undefined : "Tracking" }))}
      placeholder="Choose a type"
      {...props}
    />
  );
}
