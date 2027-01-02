import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { cents } from "../../domain/money";
import { type BankSource, linkNote } from "../lib/connections";
import { useOld } from "../lib/oldFigures";
import { accountsQuery, type AccountSummary, owesOnCard, planKeys } from "../lib/plan";
import { CountBadge } from "../ui/CountBadge";
import { clipped } from "../ui/clipped";
import { cx } from "../ui/cx";
import { Dims } from "../ui/Dims";
import { LinkMark } from "../ui/LinkMark";
import { type MenuPoint, onRightClick } from "../ui/Menu";
import { Money } from "../ui/Money";
import { Panel } from "../ui/Panel";
import { ArrowRight } from "../ui/icons";
import { AccountMenu } from "./AccountMenu";

interface AccountGroupProps {
  /** The kind of accounts, which the heading adds "accounts" to: "Budget". */
  title: string;
  accounts: AccountSummary[];
  planId: string;
  /** The account that's open beside the list. */
  selected?: string | undefined;
  /** What feeds each account, to mark the linked ones and say when a link needs something. */
  sources?: Map<string, BankSource>;
  /** In the sidebar: one line for each account, counts and balances in columns, and a mark only for a link that needs something. */
  compact?: boolean;
  /**
   * Hides the accounts behind the heading, which opens and closes them. Closed, the account that's open still shows,
   * and the heading has what the hidden ones need. The heading says how many there are, or with `total`, their total.
   */
  disclosure?: { open: boolean; onToggle: () => void; total?: boolean };
}

/** A group of accounts laid out like a group of the plan: its name and total, then a line for each account with its balance. */
export function AccountGroup({
  title,
  accounts,
  planId,
  selected,
  sources,
  compact = false,
  disclosure,
}: AccountGroupProps) {
  const headingId = useId();
  const old = useOld(planKeys.accounts(planId));
  /** The account last right-clicked, kept once its menu closes for the dialogs the menu opens. */
  const [menu, setMenu] = useState<{ accountId: string; point: MenuPoint | null } | null>(null);
  const every = useQuery(accountsQuery(planId)).data?.accounts ?? [];
  const menuAccount = every.find((a) => a.id === menu?.accountId);
  const total = cents(accounts.reduce((sum, a) => sum + a.balance, 0));
  // Under All accounts in the sidebar, the kind is enough, and leaves room for a large total.
  const name = (
    <span>
      {title}
      <span className={cx(compact && "sr-only")}> accounts</span>
    </span>
  );
  const shown = !disclosure || disclosure.open ? accounts : accounts.filter((a) => a.id === selected);
  const hidden = accounts.filter((a) => !shown.includes(a));
  const problem = hidden.map((a) => sources?.get(a.id)).find((source) => source && linkNote(source.link)?.problem);
  return (
    <Dims amounts old={old}>
      <Panel aria-labelledby={headingId} className={compact ? "py-0" : "pt-1.5 pb-1.5"}>
        {/* In the sidebar, a rule like the one above All accounts starts each group, and weight alone sets its heading apart from the accounts. */}
        <div
          className={cx(
            "flex items-center justify-between gap-3",
            compact ? "-mx-(--panel-x) min-h-10 border-t border-rule px-(--panel-x) pt-1" : "min-h-11 sm:min-h-8",
          )}
        >
          <h2 id={headingId} className={cx("min-w-0 font-bold", compact ? "text-body" : "font-display text-subtitle")}>
            {disclosure ? (
              <button
                type="button"
                aria-expanded={disclosure.open}
                onClick={disclosure.onToggle}
                className="flex min-h-9 sm:min-h-7 cursor-default items-center gap-1.5 rounded-tab text-left outline-none focus-visible:outline-2 focus-visible:outline-focus"
              >
                {name}
                <ArrowRight className={cx("size-4 flex-none transition-transform", disclosure.open && "rotate-90")} />
              </button>
            ) : (
              name
            )}
          </h2>
          {problem && (
            <span
              title={`${problem.link.institutionName}: ${linkNote(problem.link)?.text}`}
              className="-ml-1.5 flex-none text-negative"
            >
              <LinkMark />
              <span className="sr-only">A bank link needs something.</span>
            </span>
          )}
          <CountBadge
            count={hidden.reduce((sum, a) => sum + a.toApprove, 0)}
            noun={["transaction to approve", "transactions to approve"]}
            tone="quiet"
            className="ml-auto h-[18px] flex-none"
          />
          {disclosure && !disclosure.total ? (
            <span className="text-small font-semibold text-slate">{accounts.length}</span>
          ) : (
            <span className={compact ? "text-body font-bold" : "font-display text-subtitle font-extrabold"}>
              <span className="sr-only">Total: </span>
              <Money amount={total} tone="balance" />
            </span>
          )}
        </div>
        {shown.length > 0 && (
          <ul className={cx(compact && "grid grid-cols-[minmax(0,1fr)_auto_auto]")}>
            {shown.map((account) => (
              <AccountRow
                key={account.id}
                planId={planId}
                account={account}
                current={account.id === selected}
                source={sources?.get(account.id)}
                compact={compact}
                onMenu={(point) => setMenu({ accountId: account.id, point })}
              />
            ))}
          </ul>
        )}
        {menu && menuAccount && (
          <AccountMenu
            key={menuAccount.id}
            planId={planId}
            account={menuAccount}
            accounts={every}
            at={{ point: menu.point, onClose: () => setMenu({ ...menu, point: null }) }}
          />
        )}
      </Panel>
    </Dims>
  );
}

function AccountRow({
  planId,
  account,
  current,
  source,
  compact,
  onMenu,
}: {
  planId: string;
  account: AccountSummary;
  current: boolean;
  source: BankSource | undefined;
  compact: boolean;
  onMenu: (at: MenuPoint) => void;
}) {
  const note = source ? linkNote(source.link) : null;
  let mark: ReactNode = null;
  if (source && (!compact || note?.problem)) {
    mark = (
      <span
        title={`Linked to ${source.link.institutionName}`}
        className={cx("-ml-0.5 flex-none", note?.problem ? "text-negative" : "text-slate")}
      >
        <LinkMark />
      </span>
    );
  }
  const toPay = owesOnCard(account);
  return (
    // The open account sits in a pill, which takes the place of the rules above and below it.
    <li
      className={cx(
        "border-t border-rule sm:border-t-0 has-aria-[current=page]:border-transparent [&:has([aria-current=page])+li]:border-transparent",
        compact && "col-span-3 grid grid-cols-subgrid",
      )}
    >
      <Link
        to="/plans/$planId/accounts/$accountId"
        params={{ planId, accountId: account.id }}
        aria-current={current ? "page" : undefined}
        onContextMenu={onRightClick(onMenu)}
        className={cx(
          compact ? "col-span-3 grid grid-cols-subgrid" : "flex gap-2",
          "group/account -mx-2.5 min-h-11 items-center rounded-tab px-2.5 py-1 text-[0.875rem] sm:py-0.5 sm:text-small outline-none hover:bg-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus aria-[current=page]:bg-nav aria-[current=page]:font-semibold sm:min-h-7",
        )}
      >
        {/* An account with nothing to approve gives its name the counts' column too. */}
        <span className={cx("min-w-0 leading-snug", compact ? account.toApprove === 0 && "col-span-2" : "break-words")}>
          {compact ? (
            <span className="flex items-center gap-1.5">
              <span {...clipped()} className="truncate">
                {account.name}
              </span>
              {mark}
            </span>
          ) : (
            account.name
          )}
          {note && (
            <span
              className={cx(
                "block text-small font-normal",
                note.problem ? "text-negative" : "text-slate group-aria-[current=page]/account:text-ink",
              )}
            >
              {note.text}
            </span>
          )}
        </span>
        {!compact && mark}
        <CountBadge
          count={account.toApprove}
          noun={["transaction to approve", "transactions to approve"]}
          tone={compact ? "quiet" : "strong"}
          className={cx("flex-none", compact ? "ml-2 h-[18px]" : "h-5 min-w-5")}
        />
        {/* The outline reaches past the figures, so they stay in line with the other balances. */}
        <span
          title={toPay ? "To pay" : undefined}
          className={cx(
            "-mr-1.5 flex-none rounded-tab border px-[5px]",
            compact ? "ml-1 justify-self-end" : "ml-auto",
            toPay ? "border-marigold" : "border-transparent",
          )}
        >
          <Money amount={cents(account.balance)} tone={toPay ? "plain" : "balance"} scan={compact} />
          {toPay && <span className="sr-only"> to pay</span>}
        </span>
      </Link>
    </li>
  );
}
