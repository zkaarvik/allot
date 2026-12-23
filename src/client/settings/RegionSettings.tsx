/** The household's bank country and time zone, which every plan uses. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, call } from "../lib/api";
import { meQuery } from "../lib/queries";
import { showToast } from "../lib/toast";
import type { Choice } from "../ui/ChoiceSelect";
import { countryChoices, timeZoneChoices } from "./choices";
import { ChoiceForm, Part, Rows, SettingRow } from "./forms";

export function RegionSettings() {
  const queryClient = useQueryClient();
  const household = useQuery(meQuery).data?.household;

  async function save(change: { bankCountry?: string; timeZone?: string }) {
    await call(api.me.household.$put({ json: change }));
    await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
    // "Today" may have moved, and with it this month's figures.
    await queryClient.invalidateQueries({ queryKey: ["plan"] });
    showToast({ message: "Saved." });
  }

  const name = (choices: Choice[], id: string) => choices.find((c) => c.id === id)?.name ?? id;
  return (
    <Part id="region" title="Country and time zone">
      {!household ? (
        <Rows busy />
      ) : (
        <Rows>
          <SettingRow
            label="Country your banks are in"
            value={name(countryChoices(), household.bankCountry)}
            edit={(close) => (
              <ChoiceForm
                title="Country your banks are in"
                initial={household.bankCountry}
                options={countryChoices()}
                onSave={(bankCountry) => save({ bankCountry })}
                close={close}
              />
            )}
          />
          <SettingRow
            label="Time zone"
            value={name(timeZoneChoices(household.timeZone), household.timeZone)}
            edit={(close) => (
              <ChoiceForm
                title="Time zone"
                initial={household.timeZone}
                options={timeZoneChoices(household.timeZone)}
                onSave={(timeZone) => save({ timeZone })}
                close={close}
              />
            )}
          />
        </Rows>
      )}
    </Part>
  );
}
