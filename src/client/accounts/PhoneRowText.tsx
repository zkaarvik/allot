import { Fragment } from "react";
import { cents } from "../../domain/money";
import type { RegisterTransaction } from "../lib/register";
import { type SharedState, transactionSharedState } from "../lib/sharing";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";
import { Branch, LineCategory } from "./SplitRows";
import type { RowLabels } from "./transactionForm";

const SHARED_WORDS: Record<SharedState, string> = { to_share: "Shared", on_tab: "On a tab", settled: "Settled" };

interface PhoneRowTextProps {
  t: Pick<RegisterTransaction, "amount" | "lines" | "status" | "transferAccountId">;
  labels: RowLabels;
  date: string;
  /** The account's name, where the list has more than one account's transactions. */
  accountName: string | null | undefined;
  /** The category suggested for a transaction that needs one. */
  suggested?: string | null;
  /** The background while it's pressed, to suit the panel's. */
  pressed: string;
  onOpen: () => void;
}

/**
 * What a transaction says in a row on a phone, in the register and in what waits to be approved: the payee over
 * its category on the left, the amount over the date on the right, and a split's lines under them. Tapping it opens the details. Each list puts
 * its own control after it.
 */
export function PhoneRowText({ t, labels, date, accountName, suggested, pressed, onOpen }: PhoneRowTextProps) {
  const sharedState = transactionSharedState(t.lines);
  const needs = labels.category.kind === "needs" && !suggested;
  const category =
    labels.category.kind === "name"
      ? labels.category.text
      : labels.category.kind === "none"
        ? null
        : suggested
          ? `${suggested}, suggested`
          : "Needs a category";
  // Shared spending that isn't settled still needs something done, so it's as dark as the category.
  const shared = sharedState && (
    <span className={sharedState === "settled" ? undefined : "text-ink"}>{SHARED_WORDS[sharedState]}</span>
  );
  const details = [accountName, shared, t.status === "pending" ? "Pending" : null].filter(Boolean);
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cx(
        "-ml-2.5 flex min-w-0 flex-1 cursor-default flex-col rounded-tab py-2 pr-1 pl-2.5 text-left outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
        pressed,
      )}
    >
      <span className="flex w-full items-baseline justify-between gap-x-2.5">
        <span className={cx("min-w-0 truncate font-semibold", t.transferAccountId && "text-slate")}>
          {labels.payee}
        </span>
        <Money amount={cents(t.amount)} tone="flow" className="flex-none font-semibold" />
      </span>
      <span className="flex w-full items-baseline justify-between gap-x-2.5 text-small text-slate">
        <span className="min-w-0 truncate">
          {category && <span className={needs ? "font-semibold text-needs-text" : "text-ink"}>{category}</span>}
          {details.map((detail, index) => (
            <Fragment key={index}>
              {(category || index > 0) && ", "}
              {detail}
            </Fragment>
          ))}
        </span>
        <span className="tabular flex-none">{date}</span>
      </span>
      {labels.lines?.map((line, index, lines) => (
        <span key={line.id} className="flex min-h-5 w-full items-center gap-x-1.5 text-small text-slate">
          <Branch last={index === lines.length - 1} from="top-0" />
          <LineCategory category={line.category} />
          <Money amount={cents(line.amount)} tone="signed" className="ml-auto flex-none pl-1" />
        </span>
      ))}
    </button>
  );
}
