import { createFileRoute, Outlet, useLocation, useParams } from "@tanstack/react-router";
import { PhoneAccounts } from "../accounts/PhoneAccounts";
import { useWide } from "../accounts/rows";

/**
 * Accounts: the register of the account chosen, or of all of them. The accounts are in the sidebar. On a phone
 * the list is its own screen, and a register (an account's, or All accounts' at ?view=all) fills the screen.
 */
export const Route = createFileRoute("/plans/$planId/accounts")({
  component: function AccountsLayout() {
    const { planId } = Route.useParams();
    const { accountId } = useParams({ strict: false });
    const all = useLocation({ select: (l) => (l.search as { view?: string }).view === "all" });
    const wide = useWide();
    if (!wide && !accountId && !all) return <PhoneAccounts planId={planId} />;
    return (
      <main className="flex w-full min-w-0 flex-col gap-3">
        <Outlet />
      </main>
    );
  },
});
