/** Shared expenses (product plan §6, technical design §11): which plan this one shares with, the usual split, the account settling up uses, and the shared categories. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FULL_BPS, usualShareOf } from "../../domain/settlement";
import { api, call } from "../lib/api";
import { accountsQuery, planKeys } from "../lib/plan";
import { meQuery } from "../lib/queries";
import { sharingQuery } from "../lib/sharing";
import { showToast } from "../lib/toast";
import { Field } from "../ui/Field";
import { Problem } from "../ui/Problem";
import { RowForm } from "../ui/RowForm";
import { SharedCategories } from "./SharedCategories";
import { ChoiceForm, Rows, Section, SettingRow } from "./forms";

const NONE = "none";

export function SharedExpenses({ planId }: { planId: string }) {
  const queryClient = useQueryClient();
  const me = useQuery(meQuery);
  const sharing = useQuery(sharingQuery);
  const accounts = useQuery(accountsQuery(planId));
  const plan = me.data?.plans.find((p) => p.id === planId);
  const pair = sharing.data?.pairs.find((p) => p.planAId === planId || p.planBId === planId);
  const other = pair && me.data?.plans.find((p) => p.id === (pair.planAId === planId ? pair.planBId : pair.planAId));
  const about = pair ? undefined : "Share expenses with another plan and settle up who owes whom.";

  const refresh = () => queryClient.invalidateQueries({ queryKey: sharingQuery.queryKey });

  if (!plan || !sharing.data) {
    return (
      <Section id="shared-expenses" about={about}>
        <Rows busy={sharing.isPending}>
          <Problem message={sharing.error?.message ?? null} />
        </Rows>
      </Section>
    );
  }

  if (!pair) {
    const others = me.data!.plans.filter((p) => p.id !== planId && p.currency === plan.currency);
    return (
      <Section id="shared-expenses" about={about}>
        <Rows>
          <SettingRow
            label="Shares expenses with"
            value="No other plan"
            note={others.length === 0 ? `Sharing needs another plan in ${plan.currency}.` : undefined}
            edit={
              others.length === 0
                ? undefined
                : (close) => (
                    <ChoiceForm
                      title="Shares expenses with"
                      initial={NONE}
                      options={[
                        { id: NONE, name: "No other plan" },
                        ...others.map((p) => ({ id: p.id, name: p.name })),
                      ]}
                      action="Start sharing"
                      onSave={async (otherId) => {
                        if (otherId === NONE) return;
                        await call(api.sharing.pairs.$post({ json: { planAId: planId, planBId: otherId } }));
                        // Settle up joins both plans' menus, and Activity says they share now.
                        await Promise.all([
                          refresh(),
                          ...[planId, otherId].map((id) =>
                            queryClient.invalidateQueries({ queryKey: planKeys.all(id) }),
                          ),
                        ]);
                        showToast({ message: "Sharing is set up. Choose the usual split and shared categories next." });
                      }}
                      close={close}
                    />
                  )
            }
          />
        </Rows>
      </Section>
    );
  }

  const ownShare = usualShareOf(pair, planId);
  const otherPerson = other?.personName ?? "The other person";
  const settlementId = sharing.data.settlementAccounts[planId] ?? null;
  const open = (accounts.data?.accounts ?? []).filter((a) => a.onBudget && (!a.closed || a.id === settlementId));
  return (
    <Section id="shared-expenses" about={about}>
      <Rows>
        <SettingRow
          label="Shares expenses with"
          value={other?.name ?? "Another plan"}
          note="Sharing can't be stopped or moved to another plan yet."
        />
        <SettingRow
          label={`${plan.personName}'s usual share`}
          value={`${ownShare / 100}%, ${otherPerson} ${(FULL_BPS - ownShare) / 100}%`}
          edit={(close) => (
            <ShareForm
              personName={plan.personName}
              otherPerson={otherPerson}
              initial={ownShare}
              onSave={async (bps) => {
                await call(
                  api.sharing.pairs[":pairId"].$put({
                    param: { pairId: pair.id },
                    json: { usualSplitPlanId: planId, usualSplitBps: bps },
                  }),
                );
                await refresh();
                showToast({ message: `New shared items start at ${bps / 100}% for ${plan.personName}.` });
              }}
              close={close}
            />
          )}
        />
        <SettingRow
          label="Settlement account"
          value={open.find((a) => a.id === settlementId)?.name ?? "Not chosen yet"}
          todo={!settlementId}
          edit={(close) => (
            <ChoiceForm
              title="Settlement account"
              initial={settlementId ?? NONE}
              options={[
                ...(settlementId ? [] : [{ id: NONE, name: "Not chosen yet" }]),
                ...open.map((a) => ({ id: a.id, name: a.name })),
              ]}
              description="The account your e-Transfers go through."
              onSave={async (id) => {
                await call(
                  api.sharing.plans[":planId"]["settlement-account"].$put({
                    param: { planId },
                    json: { accountId: id === NONE ? null : id },
                  }),
                );
                await refresh();
                showToast({ message: "Saved." });
              }}
              close={close}
            />
          )}
        />
      </Rows>
      <SharedCategories planId={planId} />
    </Section>
  );
}

/** A typed percentage in hundredths of a percent; null when it isn't one from 0 to 100 with at most two decimals. */
function bpsOf(text: string): number | null {
  const typed = text.trim().replace(/\s*%$/, "");
  return /^\d+(\.\d{0,2})?$/.test(typed) && Number(typed) <= 100 ? Math.round(Number(typed) * 100) : null;
}

function ShareForm({
  personName,
  otherPerson,
  initial,
  onSave,
  close,
}: {
  personName: string;
  otherPerson: string;
  initial: number;
  onSave: (bps: number) => Promise<void>;
  close: () => void;
}) {
  const [percent, setPercent] = useState(String(initial / 100));
  const share = bpsOf(percent);
  return (
    <RowForm
      title={`${personName}'s usual share`}
      changed={share !== initial}
      onSave={async () =>
        share === null ? "The share is a percentage from 0 to 100, with at most two decimals." : onSave(share)
      }
      close={close}
    >
      <Field
        label={`${personName}'s usual share (%)`}
        value={percent}
        onChange={setPercent}
        inputMode="decimal"
        description={`${share === null ? "" : `${otherPerson}'s share is ${(FULL_BPS - share) / 100}%. `}Used for new shared items.`}
      />
    </RowForm>
  );
}
