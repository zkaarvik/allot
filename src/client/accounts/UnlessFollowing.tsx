import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { waitsForYnab } from "../../domain/words";
import { meQuery } from "../lib/queries";
import { Button } from "../ui/Button";

/** What's in a dialog, or why it has to wait while the plan follows YNAB. The server refuses it then too. */
export function UnlessFollowing({
  planId,
  what,
  onClose,
  children,
}: {
  planId: string;
  /** What waits, as in `waitsForYnab`. */
  what: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const plan = useQuery(meQuery).data?.plans.find((p) => p.id === planId);
  if (!plan || plan.ynabUpdatedAt === null) return children;
  return (
    <div className="flex flex-col gap-4">
      <p>{waitsForYnab(plan.name, what)}</p>
      <div className="flex justify-end">
        <Button onPress={onClose}>Close</Button>
      </div>
    </div>
  );
}
