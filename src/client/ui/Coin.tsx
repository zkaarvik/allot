import type { Cents } from "../../domain/money";
import { useFormatMoney } from "../lib/planSettings";
import { CountedMoney, useCounted } from "./counting";
import { cx } from "./cx";
import { Money } from "./Money";

interface CoinProps {
  /** The plan's money waiting for a job. Below zero means more was assigned than the plan has. */
  amount: Cents;
  /** Nothing has happened in the plan yet, so its $0.00 isn't every dollar having a job. */
  empty?: boolean;
  /** "bar" is a small piece with its amount beside it instead of inside, on the plan. */
  size?: "large" | "small" | "bar";
  className?: string;
  /** Plays the coin drop: a marigold coin falls into a slot, and this one rises out of it. Calls `onDropped` at the end. */
  dropping?: boolean;
  onDropped?: () => void;
}

const sizes = {
  large: { box: "size-[156px] border-4 shadow-[inset_0_0_0_8px_var(--coin-ring)]", label: "text-small" },
  small: { box: "size-[108px] border-[3px] shadow-[inset_0_0_0_4px_var(--coin-ring)]", label: "text-[0.6875rem]" },
  bar: { box: "size-10 border-[3px] shadow-[inset_0_0_0_3px_var(--coin-ring)]", label: "" },
} as const;

/** The amount's size, stepped down for long amounts so "$12,345.67" still fits inside the coin. */
function amountSize(size: "large" | "small", text: string) {
  const steps = {
    large: ["text-amount", "text-[1.625rem]", "text-[1.375rem]", "text-[1.25rem]"],
    small: ["text-[1.375rem]", "text-[1.125rem]", "text-[0.875rem]", "text-[0.8125rem]"],
  }[size];
  return text.length <= 7 ? steps[0] : text.length <= 9 ? steps[1] : text.length <= 10 ? steps[2] : steps[3];
}

const coinState = (amount: Cents, empty: boolean) =>
  amount < 0 ? "over" : amount > 0 ? "waiting" : empty ? "empty" : "done";
const coinLabel = {
  over: "assigned more than you have",
  done: "every dollar has a job",
  empty: "no money yet",
  waiting: "waiting for a job",
};
/** For the bar where the plan is narrow, so it stays two lines high, and between the keys for an Assigned amount. */
const coinShortLabel = { over: "over-assigned", done: "all assigned", empty: "no money yet", waiting: "to assign" };
const coinColour = {
  over: "bg-brick text-on-brick [--coin-ring:var(--color-brick-stripe)]",
  done: "bg-sage text-ink [--coin-ring:var(--color-sage-deep)]",
  empty: "bg-sage text-ink [--coin-ring:var(--color-sage-deep)]",
  waiting: "bg-marigold text-coin-text [--coin-ring:var(--color-marigold-light)]",
};

/** What an amount waiting is, in the fewest words: "to assign". */
export const coinWords = (amount: Cents, empty: boolean) => coinShortLabel[coinState(amount, empty)];

/** The coin as a small piece beside its amount, where there's only a line for it: the plan's bar. */
export function CoinAmount({ amount, empty = false }: Pick<CoinProps, "amount" | "empty">) {
  const state = coinState(amount, empty);
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <span
        aria-hidden="true"
        className={cx(
          "hidden size-8 flex-none rounded-full border-2 border-coin-edge shadow-[inset_0_0_0_3px_var(--coin-ring)] transition-colors @min-[820px]/plan:block",
          coinColour[state],
        )}
      />
      <span className="flex min-w-0 flex-col @min-[820px]/plan:flex-row @min-[820px]/plan:items-baseline @min-[820px]/plan:gap-2">
        <CountedMoney
          amount={amount}
          tone="balance"
          className="font-display text-subtitle font-extrabold @min-[820px]/plan:text-title"
        />
        <span className="text-[0.75rem] leading-tight whitespace-nowrap text-slate @min-[820px]/plan:hidden">
          {coinShortLabel[state]}
        </span>
        <span className="hidden text-small text-slate @min-[820px]/plan:block">{coinLabel[state]}</span>
      </span>
    </span>
  );
}

/**
 * The coin from the logo, holding the plan's "Waiting for a job" amount (product plan §5.1):
 * marigold with money to assign, sage at $0.00, brick when more was assigned than the plan has.
 */
export function Coin({ amount, empty = false, size = "large", className, dropping, onDropped }: CoinProps) {
  const formatMoney = useFormatMoney();
  // The $0.00 coin rises out of the slot with its amount already on it.
  const shown = useCounted(amount, dropping && size !== "bar");
  const state = coinState(amount, empty);
  const label = coinLabel[state];
  const narrowLabel = state === "over" ? coinShortLabel.over : label;
  const piece = (
    <div className={cx("relative flex-none", size !== "bar" && className)}>
      {dropping && (
        <span
          aria-hidden="true"
          className="absolute inset-x-[-8%] bottom-[-6%] h-[12%] animate-[coin-slot_1250ms_both] rounded-full bg-night shadow-opening"
          onAnimationEnd={onDropped}
        />
      )}
      <div className={cx("relative", dropping && intoSlot)}>
        <div
          className={cx(
            "flex flex-col items-center justify-center rounded-full border-coin-edge text-center transition-colors",
            coinColour[state],
            sizes[size].box,
            dropping && "animate-[coin-arrive_1250ms_both]",
          )}
        >
          {size !== "bar" && (
            <>
              <Money
                amount={shown}
                className={cx("font-display font-extrabold leading-none", amountSize(size, formatMoney(shown)))}
              />
              <span className={cx("mt-1 px-3 font-semibold leading-tight", sizes[size].label)}>{label}</span>
            </>
          )}
        </div>
      </div>
      {dropping && <FallingCoin box={sizes[size].box} />}
    </div>
  );
  if (size !== "bar") return piece;
  return (
    <div className={cx("flex items-center gap-2 whitespace-nowrap sm:gap-2.5", className)}>
      {/* The smallest phones need the room for what to do about the amount. */}
      <div className="flex-none max-[350px]:hidden">{piece}</div>
      {/* On a wider screen, room for most amounts, so what comes after it stays put as the amount changes. */}
      <span className="flex flex-col sm:min-w-[9.25rem] sm:@max-[440px]/plan:min-w-0">
        <Money
          amount={shown}
          tone={amount < 0 ? "balance" : "plain"}
          className="font-display text-[1.375rem] leading-none font-extrabold sm:text-[1.75rem] sm:@max-[440px]/plan:text-[1.375rem]"
        />
        <span className="text-small leading-tight text-slate sm:hidden">{narrowLabel}</span>
        <span className="text-small leading-tight text-slate max-sm:hidden">{label}</span>
      </span>
    </div>
  );
}

/**
 * Hides what has gone into the slot. The slot is the logo's rounded bar as an opening behind the coins:
 * 116% of a coin wide and 12% high, centred on the coin's lowest point. This cuts a coin off along the
 * slot's front edge and round ends, so it passes in front of the back edge and behind the front one. Keep
 * the two in step.
 */
const intoSlot = "[clip-path:inset(-80%_-8%_-6%_-8%_round_0_0_6%_6%)]";

/** The marigold coin: it crouches, hops and flips, then falls into the slot. Timed in styles.css. Only for show. */
function FallingCoin({ box }: { box: string }) {
  return (
    <span aria-hidden="true" className={cx("pointer-events-none absolute inset-0", intoSlot)}>
      <span className="block origin-bottom animate-[coin-drop_1250ms_both]">
        <span
          className={cx(
            "block animate-[coin-flip_1250ms_both] rounded-full border-coin-edge bg-marigold [--coin-ring:var(--color-marigold-light)]",
            box,
          )}
        />
      </span>
    </span>
  );
}
