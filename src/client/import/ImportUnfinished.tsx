/** In place of a plan's screens while its YNAB import is part way through, or being cleared: the numbers would be wrong. */
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";
import { importStatusQuery, onlyClears } from "./upload";

export function ImportUnfinished({ planId }: { planId: string }) {
  const navigate = useNavigate();
  const status = useQuery(importStatusQuery(planId));
  const clearing = status.data?.upload ? onlyClears(status.data.upload) : false;
  return (
    <main className="w-full max-w-[640px]">
      <Panel aria-labelledby="import-unfinished" className="flex flex-col items-start gap-3 py-5">
        <h1 id="import-unfinished" className="font-display text-title font-bold">
          {clearing ? "This plan is being emptied" : "The import from YNAB isn't finished"}
        </h1>
        <p>
          {clearing
            ? "The import from YNAB was stopped, and Allot is still removing what had arrived. You can use the plan once that's done."
            : "This plan has only part of its history so far, so its figures would be wrong. The import waits while its page is closed. Open it to carry on."}
        </p>
        <Button variant="primary" onPress={() => void navigate({ to: "/plans/$planId/import", params: { planId } })}>
          {clearing ? "See how it's going" : "Open the import"}
        </Button>
      </Panel>
    </main>
  );
}
