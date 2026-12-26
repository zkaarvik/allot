import { type Cents, formatMoney } from "../../domain/money";
import { useCurrency } from "../lib/planSettings";
import { cx } from "./cx";
import { useDimmed } from "./Dims";

export type MoneyTone =
  /** No colour: the amount's place already says what it is. */
  | "plain"
  /** An account balance: below zero shows in the negative colour. */
  | "balance"
  /** A transaction: inflows show in the inflow colour with a plus sign. */
  | "flow"
  /** One part of a sum: a plus or minus, and no colour. */
  | "signed";

interface MoneyProps {
  amount: Cents;
  tone?: MoneyTone;
  /** For scanning a column of balances: the dollars stand out from the cents, and zero is quiet. "strong" for the amounts that matter most. */
  scan?: boolean | "strong";
  /** Off where the amount has a colour of its own, which its cents keep. */
  quietCents?: boolean;
  className?: string;
}

/** Every amount on screen goes through this component: the plan's currency, tabular figures, a true minus, and colour by tone. */
export function Money({ amount, tone = "plain", scan = false, quietCents = true, className }: MoneyProps) {
  const currency = useCurrency();
  const dimmed = useDimmed();
  const colour =
    tone === "balance" && amount < 0 ? "text-negative" : tone === "flow" && amount > 0 ? "text-inflow" : undefined;
  const text = formatMoney(amount, currency, { sign: tone === "flow" || tone === "signed" ? "always" : "negative" });
  // Two digits after the last separator are cents; a currency without them has three there, or no separator.
  const [, dollars, minor] = (scan && /^(.*\d)([.,]\d{2})$/.exec(text)) || [];
  return (
    <span
      className={cx(
        "tabular whitespace-nowrap transition-opacity",
        scan && amount === 0 ? "text-slate" : colour,
        dimmed,
        className,
      )}
    >
      {dollars && minor && amount !== 0 ? (
        <>
          <span className={scan === "strong" ? "font-bold" : "font-medium"}>{dollars}</span>
          <span className={cx("font-normal", !colour && quietCents && "text-slate")}>{minor}</span>
        </>
      ) : (
        text
      )}
    </span>
  );
}
