/** Every plan's backups: when the last one was made, when the next is due, and making one now. */
import { useQuery } from "@tanstack/react-query";
import { dayLabel } from "../../domain/dates";
import { todayIn } from "../../domain/months";
import { timeLabel } from "../import/words";
import { backupProblem, backupsQuery, sizeLabel, useBackUpNow } from "../lib/backups";
import { errorMessage } from "../lib/errorMessage";
import { usePlanSettings } from "../lib/planSettings";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { Code } from "../ui/Code";
import { Problem } from "../ui/Problem";
import { Rows, Section, SettingRow } from "./forms";

export function BackupSettings() {
  const backups = useQuery(backupsQuery);
  const backUp = useBackUpNow();
  const today = useToday();
  const { timeZone } = usePlanSettings();
  const when = (at: number) => `${dayLabel(todayIn(timeZone, at), today)}, ${timeLabel(at, timeZone)}`;
  const status = backups.data;

  if (status && !status.setUp) {
    return (
      <Section id="backups">
        <p>
          Backups aren't set up. To turn them on, run <Code>npm run deploy -- --backups</Code>. Cloudflare can still
          restore Allot's database to any minute in the last 7 days.
        </p>
      </Section>
    );
  }
  const busy = backUp.isPending || status?.running === true;
  return (
    <Section
      id="backups"
      about="An encrypted copy of every plan, made each week."
      action={
        <Button saves size="small" variant="primary" isDisabled={!status || busy} onPress={() => backUp.mutate()}>
          {busy ? "Backing up…" : "Back up now"}
        </Button>
      }
    >
      <Problem message={backups.isError ? errorMessage(backups.error) : status ? backupProblem(status) : null} />
      {!status ? (
        !backups.isError && <Rows busy />
      ) : (
        <Rows>
          <SettingRow
            label="Last backup"
            value={status.last ? when(status.last.at) : "None yet"}
            note={
              status.last && !status.last.clean
                ? "Allot changed while this backup was being made, so parts of it may not match. For a clean copy, back up again."
                : undefined
            }
          />
          {status.last && <SettingRow label="Size" value={sizeLabel(status.last.bytes)} />}
          <SettingRow label="Next backup" value={when(status.nextAt)} />
        </Rows>
      )}
    </Section>
  );
}
