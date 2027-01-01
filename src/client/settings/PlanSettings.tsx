/** This plan's name, whose money it is, and its currency, which can change only while the plan holds no money (technical design §6.5). */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { call } from "../lib/api";
import { planApi, planKeys } from "../lib/plan";
import { meQuery } from "../lib/queries";
import { showToast } from "../lib/toast";
import { Field } from "../ui/Field";
import { Problem } from "../ui/Problem";
import { RowForm } from "../ui/RowForm";
import { currencyChoices } from "./choices";
import { ChoiceForm, Rows, Section, SettingRow } from "./forms";

const settingsQuery = (planId: string) => ({
  queryKey: [...planKeys.all(planId), "settings"] as const,
  queryFn: () => call(planApi.settings.$get({ param: { planId } })),
});

type Settings = { name: string; personName: string; currency: string; currencyLocked: boolean };
type Change = Partial<Pick<Settings, "name" | "personName" | "currency">>;

export function PlanSettings({ planId }: { planId: string }) {
  const queryClient = useQueryClient();
  const settings = useQuery(settingsQuery(planId));
  const s = settings.data;

  async function save(change: Change) {
    if (!s) return;
    const saved = await call(
      planApi.settings.$put({ param: { planId }, json: { name: s.name, personName: s.personName, ...change } }),
    );
    queryClient.setQueryData(settingsQuery(planId).queryKey, saved);
    await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
    showToast({ message: "Saved." });
  }

  const currency = (code: string) => currencyChoices(code).find((c) => c.id === code)?.name ?? code;
  return (
    <Section id="plan">
      {!s ? (
        <Rows busy={settings.isPending}>
          <Problem message={settings.error?.message ?? null} />
        </Rows>
      ) : (
        <Rows>
          <SettingRow
            label="Plan name"
            value={s.name}
            edit={(close) => (
              <TextForm
                title="Plan name"
                initial={s.name}
                required="Give the plan a name, such as Sam's plan."
                onSave={(name) => save({ name })}
                close={close}
              />
            )}
          />
          <SettingRow
            label="Whose money it tracks"
            value={s.personName}
            edit={(close) => (
              <TextForm
                title="Whose money it tracks"
                initial={s.personName}
                required="Say whose money the plan tracks, such as Sam."
                onSave={(personName) => save({ personName })}
                close={close}
              />
            )}
          />
          {s.currencyLocked ? (
            <SettingRow
              label="Currency"
              value={currency(s.currency)}
              note="Can't change once the plan has transactions, assigned money, targets or a bank link."
            />
          ) : (
            <SettingRow
              label="Currency"
              value={currency(s.currency)}
              edit={(close) => (
                <ChoiceForm
                  title="Currency"
                  initial={s.currency}
                  options={currencyChoices(s.currency)}
                  description="Can't change once the plan has transactions, assigned money, targets or a bank link."
                  onSave={(code) => save({ currency: code })}
                  close={close}
                />
              )}
            />
          )}
        </Rows>
      )}
    </Section>
  );
}

function TextForm({
  title,
  initial,
  required,
  onSave,
  close,
}: {
  title: string;
  initial: string;
  required: string;
  onSave: (value: string) => Promise<void>;
  close: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <RowForm
      title={title}
      changed={value.trim() !== initial}
      wrong={value.trim() ? null : required}
      onSave={() => onSave(value.trim())}
      close={close}
    >
      <Field label={title} value={value} onChange={setValue} />
    </RowForm>
  );
}
