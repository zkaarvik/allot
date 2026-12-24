import { useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { formatMoney, cents } from "../../domain/money";
import { useCurrency } from "../lib/planSettings";

import { useAccountWrites } from "../lib/manage";
import type { AccountSummary } from "../lib/plan";
import { ActionItem, ActionMenu } from "../ui/Menu";
import { NameDialog } from "../ui/NameDialog";
import { FileImportDialog } from "./FileImportDialog";

/** The ids of `accounts` (in list order) with one moved a place up or down among accounts of its kind. */
export function movedAccount(accounts: AccountSummary[], accountId: string, step: -1 | 1): string[] | null {
  const ids = accounts.map((a) => a.id);
  const index = ids.indexOf(accountId);
  const account = accounts[index];
  const neighbour = accounts[index + step];
  // Budget accounts always list first, so an account moves only among accounts of its own kind.
  if (!account || !neighbour || neighbour.onBudget !== account.onBudget) return null;
  ids[index] = neighbour.id;
  ids[index + step] = account.id;
  return ids;
}

/** Renaming, ordering, importing a bank file, closing and reopening an account. */
export function AccountMenu({
  planId,
  account,
  accounts,
}: {
  planId: string;
  account: AccountSummary;
  accounts: AccountSummary[];
}) {
  const currency = useCurrency();
  const writes = useAccountWrites(planId);
  const [renaming, setRenaming] = useState(false);
  const [importing, setImporting] = useState(false);
  const up = movedAccount(accounts, account.id, -1);
  const down = movedAccount(accounts, account.id, 1);
  const balance = cents(account.balance);

  return (
    <>
      <ActionMenu
        label={`Change ${account.name}`}
        trigger={
          <AriaButton
            aria-label="Change account"
            className="grid size-9 flex-none place-items-center rounded-control outline-none data-hovered:bg-raised data-focus-visible:outline-2 data-focus-visible:outline-focus max-sm:-mr-3 max-sm:size-11"
          >
            <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="currentColor">
              <circle cx="3" cy="8" r="1.5" />
              <circle cx="8" cy="8" r="1.5" />
              <circle cx="13" cy="8" r="1.5" />
            </svg>
          </AriaButton>
        }
      >
        <ActionItem onAction={() => setRenaming(true)}>Rename</ActionItem>
        {!account.closed && <ActionItem onAction={() => setImporting(true)}>Import a bank file</ActionItem>}
        <ActionItem isDisabled={!up} onAction={() => up && void writes.order.run(up).catch(() => {})}>
          Move up
        </ActionItem>
        <ActionItem isDisabled={!down} onAction={() => down && void writes.order.run(down).catch(() => {})}>
          Move down
        </ActionItem>
        {account.closed ? (
          <ActionItem onAction={() => void writes.update.run({ accountId: account.id, closed: false }).catch(() => {})}>
            Reopen
          </ActionItem>
        ) : (
          <ActionItem
            isDisabled={balance !== 0}
            onAction={() => void writes.update.run({ accountId: account.id, closed: true }).catch(() => {})}
            textValue="Close"
          >
            <span className="flex flex-col py-1.5">
              Close
              {balance !== 0 && (
                <span className="text-small text-slate">
                  Bring the balance to {formatMoney(cents(0), currency)} first.
                </span>
              )}
            </span>
          </ActionItem>
        )}
      </ActionMenu>
      <FileImportDialog planId={planId} account={account} isOpen={importing} onClose={() => setImporting(false)} />
      <NameDialog
        name={renaming ? account.name : null}
        title={`Rename ${account.name}`}
        label="Account name"
        action="Rename"
        onSave={(name) => writes.rename.run({ accountId: account.id, name })}
        onClose={() => setRenaming(false)}
      />
    </>
  );
}
