import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactElement, useState } from "react";
import { Dialog, DialogTrigger } from "react-aria-components";
import { connectionsQuery, sourcesByAccount } from "../lib/connections";
import { accountsQuery } from "../lib/plan";
import { Button } from "../ui/Button";
import { Popover } from "../ui/Popover";
import { AccountGroup } from "./AccountGroup";
import { AddAccountDialog } from "./AddAccountDialog";
import { LinkBankDialog } from "./LinkBankDialog";
import { useSyncAll } from "./useLinkActions";

interface AccountsPopoverProps {
  planId: string;
  /** The account that's open. */
  selected: string | undefined;
  /** Whether All accounts is open. */
  all: boolean;
  /** The React Aria button that opens it. */
  children: ReactElement;
}

/** Every account, beside the strip of icons: a way to each one, and to add, link and sync them, as in the whole sidebar. */
export function AccountsPopover({ planId, selected, all, children }: AccountsPopoverProps) {
  const accounts = useQuery(accountsQuery(planId)).data?.accounts ?? [];
  const links = useQuery(connectionsQuery(planId)).data?.connections ?? [];
  const sources = sourcesByAccount(links);
  const syncAll = useSyncAll(planId, links);
  const navigate = useNavigate();
  const [showClosed, setShowClosed] = useState(false);
  const [dialog, setDialog] = useState<"add" | "link" | null>(null);
  const open = accounts.filter((a) => !a.closed);
  const closed = accounts.filter((a) => a.closed);
  const groups = [
    { title: "Budget", accounts: open.filter((a) => a.onBudget) },
    { title: "Tracking", accounts: open.filter((a) => !a.onBudget) },
  ].filter((g) => g.accounts.length > 0);
  return (
    <>
      <DialogTrigger>
        {children}
        <Popover
          placement="right top"
          offset={6}
          className="w-[290px] rounded-panel bg-chalk text-ink shadow-pop outline-none data-entering:animate-[pop_160ms_var(--ease-settle)]"
        >
          <Dialog
            aria-label="Accounts"
            className="flex max-h-[80vh] flex-col gap-2 overflow-y-auto px-2 py-2 outline-none [--panel-x:10px]"
          >
            {({ close }) => (
              // Opening one closes this.
              <div
                className="contents"
                onClick={(e) => e.target instanceof Element && e.target.closest("a") && close()}
              >
                <div className="flex items-center gap-1">
                  <Link
                    to="/plans/$planId/accounts"
                    params={{ planId }}
                    search={{ view: "all" }}
                    aria-current={all ? "page" : undefined}
                    className="flex min-h-8 flex-1 items-center rounded-tab px-2.5 font-semibold outline-none hover:bg-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus aria-[current=page]:bg-nav"
                  >
                    All accounts
                  </Link>
                  {syncAll.count > 0 && (
                    <Button
                      saves
                      variant="quiet"
                      size="small"
                      isDisabled={syncAll.sync.isPending}
                      onPress={() => syncAll.sync.mutate()}
                      className="flex-none px-2.5!"
                    >
                      {syncAll.sync.isPending ? "Syncing…" : "Sync"}
                    </Button>
                  )}
                </div>
                {groups.map((g) => (
                  <AccountGroup key={g.title} {...g} planId={planId} selected={selected} sources={sources} compact />
                ))}
                {closed.length > 0 && (
                  <AccountGroup
                    title="Closed"
                    accounts={closed}
                    planId={planId}
                    selected={selected}
                    sources={sources}
                    compact
                    disclosure={{
                      open: showClosed || closed.some((a) => a.id === selected),
                      onToggle: () => setShowClosed((v) => !v),
                    }}
                  />
                )}
                <div className="flex items-center">
                  {(["add", "link"] as const).map((which) => (
                    <Button
                      key={which}
                      saves
                      variant="quiet"
                      size="small"
                      onPress={() => {
                        close();
                        setDialog(which);
                      }}
                      className="px-2.5! text-slate"
                    >
                      {which === "add" ? "Add an account" : "Link a bank"}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </Dialog>
        </Popover>
      </DialogTrigger>
      <LinkBankDialog planId={planId} isOpen={dialog === "link"} onClose={() => setDialog(null)} />
      <AddAccountDialog
        planId={planId}
        isOpen={dialog === "add"}
        onClose={() => setDialog(null)}
        onAdded={(accountId) =>
          void navigate({ to: "/plans/$planId/accounts/$accountId", params: { planId, accountId } })
        }
      />
    </>
  );
}
