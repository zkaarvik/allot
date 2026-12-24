import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { connectionsQuery, sourcesByAccount, statusMessage } from "../lib/connections";
import { accountsQuery } from "../lib/plan";
import { Button } from "../ui/Button";
import { CountBadge } from "../ui/CountBadge";
import { cx } from "../ui/cx";
import { ActionItem, ActionMenu } from "../ui/Menu";
import { Panel } from "../ui/Panel";
import { AccountGroup } from "./AccountGroup";
import { AddAccountDialog } from "./AddAccountDialog";
import { FakeBankPanel } from "./FakeBankPanel";
import { LinkBankDialog } from "./LinkBankDialog";
import { useWide } from "./rows";
import { useSyncAll } from "./useLinkActions";

const TRACKING_KEY = "allot-tracking-closed";
function trackingWasOpen() {
  try {
    return localStorage.getItem(TRACKING_KEY) === null;
  } catch {
    return true;
  }
}

interface AccountNavProps {
  planId: string;
  /** The account that's open. */
  selected?: string | undefined;
  /** Whether All accounts is open. */
  all?: boolean;
  /** In the sidebar, under the sections, where Accounts already has the count to approve. */
  sidebar?: boolean;
}

/**
 * Every account: All accounts, then budget and tracking accounts with their totals and counts to approve (D30).
 * In the whole sidebar, and a phone's Accounts screen.
 * A linked account has a mark, and says so when its link needs something.
 */
export function AccountNav({ planId, selected, all: allOpen = false, sidebar = false }: AccountNavProps) {
  const accounts = useQuery(accountsQuery(planId));
  const links = useQuery(connectionsQuery(planId)).data?.connections ?? [];
  const navigate = useNavigate();
  const wide = useWide();
  const [adding, setAdding] = useState(false);
  const [linking, setLinking] = useState(false);
  const all = useSyncAll(planId, links);
  const open = accounts.data?.accounts.filter((a) => !a.closed) ?? [];
  const closed = accounts.data?.accounts.filter((a) => a.closed) ?? [];
  const [showClosed, setShowClosed] = useState(false);
  /** Whether the sidebar shows the tracking accounts, remembered on this device. */
  const [showTracking, setShowTracking] = useState(trackingWasOpen);
  const toggleTracking = () => {
    setShowTracking(!showTracking);
    try {
      if (showTracking) localStorage.setItem(TRACKING_KEY, "1");
      else localStorage.removeItem(TRACKING_KEY);
    } catch {
      // Without storage they're open again next time.
    }
  };
  const budget = open.filter((a) => a.onBudget);
  const tracking = open.filter((a) => !a.onBudget);
  const toApprove = open.reduce((sum, a) => sum + a.toApprove, 0);
  const group = { planId, selected, sources: sourcesByAccount(links), compact: sidebar };

  return (
    <nav
      aria-label="Accounts"
      aria-busy={accounts.isPending || undefined}
      className={cx("flex w-full min-w-0 flex-col", sidebar ? "gap-2" : "gap-3")}
    >
      <Panel
        aria-label="All accounts"
        className={cx(
          "flex items-center gap-2",
          sidebar ? "rounded-none! border-t border-rule pt-3 pb-0" : "pt-1.5 pb-1.5",
        )}
      >
        <Link
          to="/plans/$planId/accounts"
          params={{ planId }}
          search={{ view: "all" }}
          aria-current={allOpen ? "page" : undefined}
          className={cx(
            "-ml-2.5 flex min-h-11 flex-1 items-center gap-2 rounded-tab px-2.5 outline-none hover:bg-raised focus-visible:outline-2 focus-visible:outline-focus aria-[current=page]:bg-nav sm:min-h-7",
            sidebar ? "font-semibold" : "font-display text-subtitle font-bold",
          )}
        >
          All accounts
          {!sidebar && (
            <CountBadge
              count={toApprove}
              noun={["transaction to approve", "transactions to approve"]}
              className="h-5 min-w-5 font-sans"
            />
          )}
        </Link>
        {all.count > 0 && (
          <Button
            saves
            variant="quiet"
            size="small"
            isDisabled={all.sync.isPending}
            onPress={() => all.sync.mutate()}
            className="-mr-2.5 flex-none px-2.5!"
          >
            {all.sync.isPending ? "Syncing…" : "Sync"}
          </Button>
        )}
      </Panel>
      {accounts.isError && <p className="px-3 py-2 text-small text-negative">{accounts.error.message}</p>}
      {budget.length > 0 && <AccountGroup title="Budget" accounts={budget} {...group} />}
      {tracking.length > 0 && (
        <AccountGroup
          title="Tracking"
          accounts={tracking}
          {...group}
          disclosure={sidebar ? { open: showTracking, onToggle: toggleTracking, total: true } : undefined}
        />
      )}
      {closed.length > 0 && (
        <AccountGroup
          title="Closed"
          accounts={closed}
          {...group}
          disclosure={{
            open: showClosed || closed.some((a) => a.id === selected),
            onToggle: () => setShowClosed((v) => !v),
          }}
        />
      )}
      <LeftOver planId={planId} links={links} />
      <div className="-mt-1 flex flex-wrap items-center px-1 text-slate">
        <Button saves variant="quiet" size="small" onPress={() => setAdding(true)} className="text-slate">
          Add an account
        </Button>
        <Button
          saves
          variant="quiet"
          size="small"
          onPress={() => setLinking(true)}
          className="text-slate max-sm:hidden"
        >
          Link a bank
        </Button>
        {/* The phone has these in its header's menu, or leaves them to a wider screen. */}
        {wide && (
          <ActionMenu
            label="More for accounts"
            trigger={
              <AriaButton
                aria-label="More for accounts"
                className="ml-auto grid size-7 place-items-center rounded-tab outline-none data-focus-visible:outline-2 data-focus-visible:outline-focus data-hovered:bg-ink/5"
              >
                <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="currentColor">
                  <circle cx="3" cy="8" r="1.5" />
                  <circle cx="8" cy="8" r="1.5" />
                  <circle cx="13" cy="8" r="1.5" />
                </svg>
              </AriaButton>
            }
          >
            <ActionItem onAction={() => void navigate({ to: "/plans/$planId/connections", params: { planId } })}>
              Bank links
            </ActionItem>
            <ActionItem onAction={() => void navigate({ to: "/plans/$planId/rules", params: { planId } })}>
              Payee rules
            </ActionItem>
            <ActionItem onAction={() => void navigate({ to: "/plans/$planId/import", params: { planId } })}>
              Import from YNAB
            </ActionItem>
          </ActionMenu>
        )}
      </div>
      <LinkBankDialog planId={planId} isOpen={linking} onClose={() => setLinking(false)} />
      {import.meta.env.DEV && (selected || allOpen || !sidebar) && <FakeBankPanel planId={planId} />}
      <AddAccountDialog
        planId={planId}
        isOpen={adding}
        onClose={() => setAdding(false)}
        onAdded={(accountId) =>
          void navigate({ to: "/plans/$planId/accounts/$accountId", params: { planId, accountId } })
        }
      />
    </nav>
  );
}

/** What no account's row can say: problems with links that feed none, bank accounts Allot hasn't been given, and ones that feed nothing. */
function LeftOver({ planId, links }: { planId: string; links: Parameters<typeof sourcesByAccount>[0] }) {
  const unfed = links.flatMap((l) => l.accounts).filter((a) => a.accountId === null).length;
  const notes = links.flatMap((link) => {
    const problem = link.accounts.some((a) => a.accountId) ? null : statusMessage(link.institutionName, link.status);
    if (problem) return [{ key: link.id, text: problem, problem: true }];
    return link.newAccountsAt !== null
      ? [{ key: link.id, text: `${link.institutionName} has new accounts.`, problem: false }]
      : [];
  });
  if (unfed > 0)
    notes.push({
      key: "unfed",
      text: unfed === 1 ? "1 bank account isn't being used." : `${unfed} bank accounts aren't being used.`,
      problem: false,
    });
  if (notes.length === 0) return null;
  return (
    <div className="px-(--panel-x) text-small">
      {notes.map((n) => (
        <p key={n.key} className={n.problem ? "text-negative" : "text-slate"}>
          {n.text}
        </p>
      ))}
      <Link
        to="/plans/$planId/connections"
        params={{ planId }}
        className="rounded-tab font-semibold underline underline-offset-2 outline-none focus-visible:outline-2 focus-visible:outline-focus max-sm:inline-block max-sm:py-2"
      >
        Open bank links
      </Link>
    </div>
  );
}
