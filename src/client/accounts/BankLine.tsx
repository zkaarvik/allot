/**
 * The bank behind an account, at the top of its register: which bank account feeds it, when that last synced and
 * what to do when it can't, and changing the link. The header shows the bank's balance beside the account's own. An account entered by hand can be linked from here.
 */
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { useReadOnly } from "../lib/connection";
import {
  type BankSource,
  canSync,
  connectionsQuery,
  sourcesByAccount,
  statusMessage,
  syncedLabel,
} from "../lib/connections";
import type { AccountSummary } from "../lib/plan";
import { usePlanSettings } from "../lib/planSettings";
import { useNarrow } from "../lib/useBeside";
import { cx } from "../ui/cx";
import { LinkMark } from "../ui/LinkMark";
import { ActionItem, ActionMenu, ActionSection } from "../ui/Menu";
import { LinkBankDialog } from "./LinkBankDialog";
import { RemoveLinkDialog } from "./RemoveLinkDialog";
import { useFeed, useLinkActions } from "./useLinkActions";

const action =
  "cursor-default rounded-tab font-semibold text-ink underline underline-offset-2 outline-none data-disabled:opacity-50 data-focus-visible:outline-2 data-focus-visible:outline-focus data-hovered:no-underline max-sm:py-1.5";

/**
 * `place` is where it goes: a linked account's bank has the line under the header. One that isn't linked only has
 * a small "Link a bank" beside its name, or the line where there's no room there (`useNarrow`).
 */
export function BankLine({
  planId,
  account,
  place,
}: {
  planId: string;
  account: AccountSummary;
  place: "title" | "line";
}) {
  const narrow = useNarrow();
  const connections = useQuery(connectionsQuery(planId));
  const [linking, setLinking] = useState(false);
  if (!connections.data || account.closed) return null;
  const links = connections.data.connections;
  const source = sourcesByAccount(links).get(account.id);
  const spare = links.flatMap((link) =>
    link.accounts.filter((bank) => bank.accountId === null && !bank.otherCurrency).map((bank) => ({ link, bank })),
  );
  const choices = { planId, account, spare, onLinkBank: () => setLinking(true) };
  return (
    <>
      {source
        ? place === "line" && <Linked key={source.link.id} source={source} {...choices} />
        : (place === "title") === !narrow && <NotLinked brief={!narrow} {...choices} />}
      <LinkBankDialog planId={planId} forAccount={account} isOpen={linking} onClose={() => setLinking(false)} />
    </>
  );
}

interface ChoicesProps {
  planId: string;
  account: AccountSummary;
  /** Bank accounts already linked that feed nothing yet. */
  spare: BankSource[];
  onLinkBank: () => void;
}

/** Ends with a period, unless "a.m." already did. */
const sentence = (text: string) => (text.endsWith(".") ? text : `${text}.`);
const bankName = ({ name, mask }: BankSource["bank"]) => (mask ? `${name}, ending ${mask}` : name);

function NotLinked({ planId, account, spare, onLinkBank, brief }: ChoicesProps & { brief: boolean }) {
  const readOnly = useReadOnly();
  const feed = useFeed(planId);
  const link = brief ? cx(action, "font-normal! text-slate! data-hovered:text-ink!") : action;
  return (
    <p className="flex flex-none flex-wrap items-center gap-x-2.5 text-small text-slate">
      {!brief && "Not linked to a bank."}
      {spare.length === 0 ? (
        <AriaButton isDisabled={readOnly} onPress={onLinkBank} className={link}>
          Link a bank
        </AriaButton>
      ) : (
        <ActionMenu
          label={`Link ${account.name} to a bank`}
          trigger={
            <AriaButton isDisabled={readOnly || feed.isPending} className={link}>
              Link a bank
            </AriaButton>
          }
        >
          <SpareAccounts account={account} spare={spare} feed={feed} />
          <ActionItem onAction={onLinkBank}>Link another bank</ActionItem>
        </ActionMenu>
      )}
    </p>
  );
}

function SpareAccounts({
  account,
  spare,
  feed,
}: {
  account: AccountSummary;
  spare: BankSource[];
  feed: ReturnType<typeof useFeed>;
}) {
  return (
    <ActionSection title={`Bring in ${account.name} transactions from`}>
      {spare.map(({ link, bank }) => (
        <ActionItem
          key={bank.connectionAccountId}
          id={bank.connectionAccountId}
          textValue={bankName(bank)}
          onAction={() => feed.mutate({ bank, feed: account.id, accountName: account.name })}
        >
          <span className="flex min-w-0 flex-col py-1">
            <span className="truncate">{bankName(bank)}</span>
            <span className="text-small text-slate">{link.institutionName}</span>
          </span>
        </ActionItem>
      ))}
    </ActionSection>
  );
}

function Linked({ planId, account, spare, onLinkBank, source: { link, bank } }: ChoicesProps & { source: BankSource }) {
  const { timeZone } = usePlanSettings();
  const readOnly = useReadOnly();
  const navigate = useNavigate();
  const actions = useLinkActions(planId, link);
  const feed = useFeed(planId);
  const [removing, setRemoving] = useState(false);
  const paused = link.status === "paused";
  const problem = statusMessage(link.institutionName, link.status);
  const off = readOnly || actions.busy;
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 text-small text-slate">
      <p>
        <LinkMark className={cx("mr-1.5 inline-block align-[-2px]", problem && "text-negative")} />
        <span className="max-sm:hidden">{bankName(bank)} at </span>
        {link.institutionName}. {paused ? "Syncing is paused." : sentence(syncedLabel(link.lastSyncedAt, timeZone))}
        {problem && <span className="text-negative"> {problem}</span>}
      </p>
      <span className="flex gap-x-2.5">
        {actions.needsSignIn ? (
          <AriaButton isDisabled={off} onPress={() => actions.relink.mutate(false)} className={action}>
            {actions.relink.isPending ? "Signing in…" : "Sign in again"}
          </AriaButton>
        ) : paused ? (
          <AriaButton isDisabled={off} onPress={() => actions.resume.mutate()} className={action}>
            {actions.resume.isPending ? "Resuming…" : "Resume syncing"}
          </AriaButton>
        ) : (
          canSync(link) && (
            <AriaButton isDisabled={off} onPress={() => actions.sync.mutate()} className={action}>
              {actions.sync.isPending ? "Syncing…" : "Sync now"}
            </AriaButton>
          )
        )}
        <ActionMenu
          label={`The bank link for ${account.name}`}
          trigger={
            <AriaButton isDisabled={off || feed.isPending} className={action}>
              Change link
            </AriaButton>
          }
        >
          {spare.length > 0 && <SpareAccounts account={account} spare={spare} feed={feed} />}
          <ActionItem onAction={onLinkBank}>Link another bank</ActionItem>
          <ActionItem onAction={() => feed.mutate({ bank, feed: "skip", accountName: undefined })}>Unlink</ActionItem>
          <ActionItem onAction={() => setRemoving(true)}>Pause or remove {link.institutionName}…</ActionItem>
          <ActionItem onAction={() => void navigate({ to: "/plans/$planId/connections", params: { planId } })}>
            All bank links
          </ActionItem>
        </ActionMenu>
      </span>
      <RemoveLinkDialog link={link} isOpen={removing} onClose={() => setRemoving(false)} actions={actions} />
    </div>
  );
}
