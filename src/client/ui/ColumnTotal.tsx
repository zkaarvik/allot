import type { Cents } from "../../domain/money";
import { Blank } from "./Blank";
import { CountedMoney } from "./counting";
import { cx } from "./cx";

/** A figure under its name, right-aligned: the totals in the plan's bar, and an account's balances. Null while it loads. */
export function ColumnTotal({ label, amount, className }: { label: string; amount: Cents | null; className?: string }) {
  return (
    <div className={cx("text-right leading-tight", className)}>
      <span className="block text-small text-slate">{label}</span>
      {amount === null ? (
        <Blank className="w-16" />
      ) : (
        <CountedMoney amount={amount} tone="balance" className="font-semibold" />
      )}
    </div>
  );
}
