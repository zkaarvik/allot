import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { formatMoney, cents } from "../../domain/money";
import { useCurrency } from "../lib/planSettings";

import { useAccountWrites } from "../lib/manage";
import type { AccountSummary } from "../lib/plan";
import { ActionItem, ActionMenu, type MenuPoint, PointMenu } from "../ui/Menu";
import { MoreButton } from "../ui/MoreButton";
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

/** Renaming, ordering, importing a bank file, closing and reopening an account, from its header or `at` a right click on it in a list. */
export function AccountMenu({
  planId,
  account,
  accounts,
  at,
}: {
  planId: string;
  account: AccountSummary;
  /** Every account of the plan, which it's moved among. */
  accounts: AccountSummary[];
  /** For a list: where the menu is open, if it is. It has no button then. */
  at?: { point: MenuPoint | null; onClose: () => void };
}) {
  const router = useRouter();
  const currency = useCurrency();
  const writes = useAccountWrites(planId);
  const [renaming, setRenaming] = useState(false);
  const [importing, setImporting] = useState(false);
  const up = movedAccount(accounts, account.id, -1);
  const down = movedAccount(accounts, account.id, 1);
  const balance = cents(account.balance);
  const label = `Change ${account.name}`;
  const items = (
    <>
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
    </>
  );

  return (
    <>
      {at ? (
        at.point && (
          <PointMenu at={at.point} label={label} onClose={at.onClose}>
            {/* The browser's own menu for the link has this, and this menu takes its place. */}
            <ActionItem
              href={
                router.buildLocation({
                  to: "/plans/$planId/accounts/$accountId",
                  params: { planId, accountId: account.id },
                }).href
              }
              target="_blank"
            >
              Open in a new tab
            </ActionItem>
            {items}
          </PointMenu>
        )
      ) : (
        <ActionMenu label={label} trigger={<MoreButton label="Change account" className="max-sm:-mr-3" />}>
          {items}
        </ActionMenu>
      )}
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
