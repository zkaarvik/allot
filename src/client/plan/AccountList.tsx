import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { AddAccountDialog } from "../accounts/AddAccountDialog";
import { accountsQuery } from "../lib/plan";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";

/** Asks for accounts beside a plan whose accounts are all closed. The open ones are in the sidebar, or a phone's Accounts. */
export function AccountList({ planId }: { planId: string }) {
  const accounts = useQuery(accountsQuery(planId)).data?.accounts ?? [];
  const [adding, setAdding] = useState(false);
  // A plan that has never had one asks for its accounts at the top (GettingStarted).
  if (accounts.length === 0 || accounts.some((a) => !a.closed)) return null;
  return (
    <Panel>
      <h2 className="font-display text-subtitle font-bold">Accounts</h2>
      <p className="mt-2 text-small text-slate">Add the accounts your money is in.</p>
      <Button variant="primary" size="small" onPress={() => setAdding(true)} className="mt-3">
        Add an account
      </Button>
      <AddAccountDialog planId={planId} isOpen={adding} onClose={() => setAdding(false)} />
    </Panel>
  );
}
