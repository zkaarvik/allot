/** Whether YNAB imports pause before Cloudflare's free daily limit, for every plan (technical design §10.4). */
import { useQuery } from "@tanstack/react-query";
import { errorMessage } from "../lib/errorMessage";
import { meQuery } from "../lib/queries";
import { Part } from "../settings/forms";
import { Checkbox } from "../ui/Checkbox";
import { Panel } from "../ui/Panel";
import { Problem } from "../ui/Problem";
import { IMPORT_LIMIT_ABOUT, IMPORT_LIMIT_LABEL, useImportLimit } from "./importLimit";

export function ImportLimitSetting({ planId }: { planId: string }) {
  const household = useQuery(meQuery).data?.household;
  const limit = useImportLimit(planId);
  if (!household) return null;
  return (
    <Part id="import-limit" title="Importing from YNAB">
      <Panel className="flex flex-col gap-3 py-4">
        <Checkbox
          isSelected={household.importDailyLimit}
          isDisabled={limit.isPending}
          onChange={(on) => limit.mutate(on)}
          description={`Applies to imports into every plan. ${IMPORT_LIMIT_ABOUT}`}
        >
          {IMPORT_LIMIT_LABEL}
        </Checkbox>
        <Problem message={limit.isError ? errorMessage(limit.error) : null} />
      </Panel>
    </Part>
  );
}
