/** Above every screen but Settings when the last backup failed or a weekly one was missed (technical design §16). */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { backupProblem, backupsQuery, useBackUpNow } from "../lib/backups";
import { useReadOnly } from "../lib/connection";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";

export function BackupBanner({ planId }: { planId: string }) {
  const { data: status } = useQuery(backupsQuery);
  const backUp = useBackUpNow();
  const readOnly = useReadOnly();
  const problem = status?.setUp ? backupProblem(status) : null;
  if (!problem || readOnly) return null;
  return (
    <Panel aria-label="Backup problem" className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 py-2">
      <p className="min-w-0 flex-1 basis-60 font-semibold text-negative">{problem}</p>
      <Link
        to="/plans/$planId/settings/$section"
        params={{ planId, section: "backups" }}
        className="font-semibold underline"
      >
        See backups
      </Link>
      <Button saves size="small" isDisabled={backUp.isPending} onPress={() => backUp.mutate()}>
        Back up now
      </Button>
    </Panel>
  );
}
