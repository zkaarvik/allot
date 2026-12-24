/**
 * Bank links (technical design §9.1 and §9.4): each link's health and what each of its bank accounts
 * feeds, the ones that need something first. Syncing every bank, and for one bank sync now, sign in again,
 * choose new accounts, stop syncing, resume and remove (decided T3), and how many Plaid links the household
 * has used of Plaid's cap.
 */
import { useQuery } from "@tanstack/react-query";
import { plural } from "../../domain/words";
import { usePageTitle } from "../lib/pageTitle";
import { usePlanSettings } from "../lib/planSettings";
import { useState } from "react";
import { BankBalance, type Feed, FeedSelect, LinkBankDialog, OtherCurrencyNote } from "../accounts/LinkBankDialog";
import { RemoveLinkDialog } from "../accounts/RemoveLinkDialog";
import { useFeed, useLinkActions, useSyncAll } from "../accounts/useLinkActions";
import {
  type BankAccount,
  canSync,
  type Connection,
  connectionsQuery,
  linkNote,
  providersQuery,
  statusMessage,
  syncedLabel,
} from "../lib/connections";
import { accountsQuery } from "../lib/plan";
import { Button } from "../ui/Button";
import { SettingsHeader } from "../ui/SettingsHeader";
import { cx } from "../ui/cx";
import { ActionItem, ActionMenu } from "../ui/Menu";
import { Panel } from "../ui/Panel";

const PROVIDER_LABEL: Record<string, string> = {
  plaid: "Through Plaid",
  fake: "Fake bank (development)",
  simplefin: "Through SimpleFIN",
  extension: "Browser extension",
};

export function ConnectionsScreen({ planId }: { planId: string }) {
  usePageTitle("Bank links");
  const connections = useQuery(connectionsQuery(planId));
  const providers = useQuery(providersQuery(planId));
  const [linking, setLinking] = useState(false);
  const links = [...(connections.data?.connections ?? [])].sort(
    (a, b) => Number(needsSomething(b)) - Number(needsSomething(a)),
  );
  const all = useSyncAll(planId, links);
  const plaid = connections.data?.plaidLinks;
  const plaidOn = providers.data?.providers.includes("plaid") ?? false;

  return (
    <div className="flex flex-col gap-3">
      <SettingsHeader
        title="Bank links"
        about={
          <>
            <p>The banks you've linked, and where their transactions go.</p>
            {plaid && (plaidOn || plaid.used > 0) && (
              <p>
                {plaid.used} of {plaid.limit} Plaid links used. Removed links still count.
              </p>
            )}
          </>
        }
        action={
          <>
            {all.count > 0 && (
              <Button saves size="small" isDisabled={all.sync.isPending} onPress={() => all.sync.mutate()}>
                {all.sync.isPending ? "Syncing…" : "Sync all"}
              </Button>
            )}
            <Button size="small" variant="primary" onPress={() => setLinking(true)}>
              Link a bank
            </Button>
          </>
        }
      />

      {connections.isPending ? (
        <Panel aria-busy="true" className="h-[240px]" />
      ) : connections.isError ? (
        <Panel>
          <p className="text-negative">{connections.error.message}</p>
        </Panel>
      ) : links.length === 0 ? (
        <Panel>
          <h2 className="font-display text-subtitle font-bold">No bank links yet</h2>
          <p className="mt-2 max-w-[60ch] text-slate">
            Link a bank to bring in its transactions, or import a file into an account.
          </p>
        </Panel>
      ) : (
        links.map((link) => <LinkPanel key={link.id} planId={planId} link={link} />)
      )}
      <LinkBankDialog planId={planId} isOpen={linking} onClose={() => setLinking(false)} />
    </div>
  );
}

/** Whether a link waits for the person, so it goes first. */
const needsSomething = (link: Connection) => linkNote(link)?.problem === true || link.newAccountsAt !== null;

function LinkPanel({ planId, link }: { planId: string; link: Connection }) {
  const { timeZone } = usePlanSettings();
  const actions = useLinkActions(planId, link);
  const [removing, setRemoving] = useState(false);
  const [showUnused, setShowUnused] = useState(false);
  const used = link.accounts.filter((bank) => bank.accountId !== null);
  const unused = link.accounts.filter((bank) => bank.accountId === null);
  const row = (bank: BankAccount) => (
    <BankAccountRow key={bank.connectionAccountId} planId={planId} link={link} bank={bank} />
  );
  const paused = link.status === "paused";
  const problem = statusMessage(link.institutionName, link.status);
  return (
    <Panel aria-label={link.institutionName} className="pt-2.5 pb-1.5">
      <div className="mb-1.5 flex items-start gap-2 sm:items-center">
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="min-w-0">
            <h2 className="font-display text-subtitle font-bold">{link.institutionName}</h2>
            <p className="text-small text-slate">
              {PROVIDER_LABEL[link.provider] ?? link.provider}.{" "}
              {paused ? "Syncing paused" : syncedLabel(link.lastSyncedAt, timeZone)}
            </p>
            {problem && <p className="mt-1 text-negative">{problem}</p>}
            {!actions.needsSignIn && link.newAccountsAt !== null && (
              <p className="mt-1">{link.institutionName} has new accounts.</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {actions.needsSignIn && (
              <Button
                variant="primary"
                size="small"
                isDisabled={actions.busy}
                onPress={() => actions.relink.mutate(false)}
              >
                {actions.relink.isPending ? "Signing in…" : "Sign in again"}
              </Button>
            )}
            {!actions.needsSignIn && link.newAccountsAt !== null && (
              <Button size="small" isDisabled={actions.busy} onPress={() => actions.relink.mutate(true)}>
                {actions.relink.isPending ? "Opening…" : "Choose new accounts"}
              </Button>
            )}
            {paused && (
              <Button size="small" isDisabled={actions.busy} onPress={() => actions.resume.mutate()}>
                {actions.resume.isPending ? "Resuming…" : "Resume syncing"}
              </Button>
            )}
            {(link.status === "error" || actions.sync.isPending) && (
              <Button size="small" isDisabled={actions.busy} onPress={() => actions.sync.mutate()}>
                {actions.sync.isPending ? "Syncing…" : "Sync now"}
              </Button>
            )}
          </div>
        </div>
        <ActionMenu
          label={`More for ${link.institutionName}`}
          trigger={
            <Button
              variant="quiet"
              size="small"
              aria-label={`More for ${link.institutionName}`}
              isDisabled={actions.busy}
            >
              <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="currentColor">
                <circle cx="3" cy="8" r="1.5" />
                <circle cx="8" cy="8" r="1.5" />
                <circle cx="13" cy="8" r="1.5" />
              </svg>
            </Button>
          }
        >
          {canSync(link) && <ActionItem onAction={() => actions.sync.mutate()}>Sync now</ActionItem>}
          <ActionItem onAction={() => setRemoving(true)}>Pause or remove…</ActionItem>
        </ActionMenu>
      </div>
      {used.length > 0 && <ul aria-label={`${link.institutionName} accounts`}>{used.map(row)}</ul>}
      {unused.length > 0 && (
        <div className="border-t border-rule">
          <button
            type="button"
            aria-expanded={showUnused}
            onClick={() => setShowUnused(!showUnused)}
            className="flex min-h-11 cursor-default items-center gap-1.5 rounded-tab text-small font-semibold text-slate outline-none hover:text-ink focus-visible:outline-2 focus-visible:outline-focus sm:min-h-9"
          >
            {plural(unused.length, "account", "accounts")} not used
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className={cx("size-4 transition-transform", showUnused && "rotate-180")}
            >
              <path
                d="M4 6l4 4 4-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          {showUnused && <ul aria-label={`${link.institutionName} accounts not used`}>{unused.map(row)}</ul>}
        </div>
      )}
      <RemoveLinkDialog link={link} isOpen={removing} onClose={() => setRemoving(false)} actions={actions} />
    </Panel>
  );
}

/** One bank account: its balance at the bank and the Allot account it feeds, changed in place. */
function BankAccountRow({ planId, link, bank }: { planId: string; link: Connection; bank: BankAccount }) {
  const accounts = useQuery(accountsQuery(planId));
  const fedElsewhere = new Set(
    link.accounts
      .filter((a) => a.connectionAccountId !== bank.connectionAccountId && a.accountId)
      .map((a) => a.accountId),
  );
  const open = (accounts.data?.accounts ?? []).filter(
    (a) => !a.closed && (a.id === bank.accountId || !fedElsewhere.has(a.id)),
  );
  const current: Feed = bank.accountId ?? "skip";

  const change = useFeed(planId);

  return (
    <li className="grid items-center gap-x-4 gap-y-1.5 border-t border-rule py-1.5 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,18rem)]">
      <span className="min-w-0">
        <span className="font-semibold">{bank.name}</span>
        {bank.mask && <span className="ml-2 text-small text-slate">ending {bank.mask}</span>}
      </span>
      <span className="text-small text-slate sm:text-right">
        {bank.balanceCurrent !== null ? (
          <>
            At the bank <BankBalance amount={bank.balanceCurrent} otherCurrency={bank.otherCurrency} />
          </>
        ) : (
          "No balance from the bank"
        )}
      </span>
      {bank.otherCurrency && current === "skip" ? (
        <OtherCurrencyNote code={bank.otherCurrency} />
      ) : (
        <FeedSelect
          compact
          label={`Where ${bank.name} transactions go`}
          value={current}
          onChange={(feed) =>
            feed !== current && change.mutate({ bank, feed, accountName: open.find((a) => a.id === feed)?.name })
          }
          options={
            bank.otherCurrency
              ? // Fed before Allot knew its currency: it can only stop. Sync already leaves its transactions out.
                [
                  ...open.filter((a) => a.id === current).map((a) => ({ id: a.id, name: a.name })),
                  { id: "skip", name: "Don't use" },
                ]
              : [
                  ...(current === "skip" ? [{ id: "new", name: `A new account, ${bank.name}` }] : []),
                  ...open.map((a) => ({ id: a.id, name: a.name })),
                  { id: "skip", name: "Don't use" },
                ]
          }
        />
      )}
    </li>
  );
}
