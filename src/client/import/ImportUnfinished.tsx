/** In place of a plan's screens while its YNAB import is part way through: the numbers would be wrong. */
import { useNavigate } from "@tanstack/react-router";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";

export function ImportUnfinished({ planId }: { planId: string }) {
  const navigate = useNavigate();
  return (
    <main className="w-full max-w-[640px]">
      <Panel aria-labelledby="import-unfinished" className="flex flex-col items-start gap-3 py-5">
        <h1 id="import-unfinished" className="font-display text-title font-bold">
          The import from YNAB isn't finished
        </h1>
        <p>
          This plan has only part of its history so far, so its figures would be wrong. The import waits while its page
          is closed. Open it to carry on.
        </p>
        <Button variant="primary" onPress={() => void navigate({ to: "/plans/$planId/import", params: { planId } })}>
          Open the import
        </Button>
      </Panel>
    </main>
  );
}
